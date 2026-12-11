package workspace

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"agent-workbench/internal/shared"
)

// Each plan identifies the common ancestor with Main. Returning the task
// branch there drops only its unmerged history, even after Main advances.
type discardPlan struct {
	git                                    reviewGit
	branch, head, main, base, tree, staged string
	paths                                  []string
	ahead                                  int
	index                                  *reviewIndex
}

func (m *Manager) discardThread(w http.ResponseWriter, ctx context.Context, id string, req shared.WorktreeReviewRequest) {
	var result shared.WorktreeReview
	err := withProjectLock(ctx, m.project, func() error {
		tmp, err := os.MkdirTemp(reviewTemp(ctx, m.project.Name()), ".discard-")
		if err != nil {
			return err
		}
		defer os.RemoveAll(tmp)
		repos := m.cfg.Repositories
		if len(repos) != 1 {
			repos = append([]shared.ProjectRepository{{}}, repos...)
		}
		var plans []discardPlan
		digest := sha256.New()
		for i, repo := range repos {
			rel := m.repositoryDirectory(repo.Name)
			src := filepath.Join("worktrees", id, rel)
			main := filepath.Join("main", rel)
			if err := validateLinkedCheckout(m.project, main, src); err != nil {
				return err
			}
			info, err := m.project.Lstat(filepath.Join(main, ".git"))
			if err != nil || !info.IsDir() {
				return errReviewUnavailable
			}
			task := reviewGit{ctx: ctx, dir: filepath.Join(m.project.Name(), src)}
			target := reviewGit{ctx: ctx, dir: filepath.Join(m.project.Name(), main)}
			p, err := task.prepareDiscard(id, target, filepath.Join(tmp, strconv.Itoa(i)))
			if err != nil {
				return err
			}
			fmt.Fprintf(digest, "%s\x00%s\x00%s\x00%s\x00%s\x00%s\x00", src, p.head, p.main, p.tree, p.base, p.staged)
			result.CommitsAhead += p.ahead
			for _, name := range p.paths {
				result.Files = append(result.Files, shared.WorktreeReviewFile{Path: filepath.Join(rel, name)})
			}
			plans = append(plans, p)
		}
		result.Version = fmt.Sprintf("%x", digest.Sum(nil))
		if req.Action == "discard-preview" {
			return nil
		}
		if result.Version != req.Version {
			return errReviewChanged
		}
		// Acquire every Git index lock before applying the first checkout.
		for i := range plans {
			p := &plans[i]
			if len(p.paths) == 0 && p.head == p.base {
				continue
			}
			live := p.git
			live.index = ""
			p.index, err = live.lockIndex()
			if err != nil {
				return err
			}
			defer p.index.release()
			if staged, err := p.index.git.value("write-tree"); err != nil || staged != p.staged {
				return errReviewChanged
			}
			if err = p.index.resetPaths(p.base, p.paths); err != nil {
				return err
			}
			// A directory pathspec can also match private staged descendants.
			changed, err := p.index.git.paths("diff", "--cached", "--no-renames", "--name-only", "-z", p.staged, "--")
			if err != nil {
				return err
			}
			for _, path := range changed {
				if !slices.Contains(p.paths, path) {
					return errReviewUnavailable
				}
			}
		}
		for _, p := range plans {
			if p.index != nil {
				if err := p.apply(); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		if errors.Is(err, errReviewChanged) {
			shared.Error(w, 409, "WORKTREE_REVIEW_CHANGED")
		} else {
			shared.Error(w, 409, "WORKTREE_DISCARD_UNAVAILABLE")
		}
		return
	}
	shared.JSON(w, 200, shared.RepositoryView{Review: &result})
}

func (g reviewGit) prepareDiscard(id string, main reviewGit, index string) (discardPlan, error) {
	p := discardPlan{git: g, branch: "refs/heads/task/" + id}
	ref, err := g.value("symbolic-ref", "HEAD")
	if err != nil || ref != p.branch {
		return p, errReviewUnavailable
	}
	if _, err = g.idleGitDir(); err != nil {
		return p, err
	}
	if p.head, err = g.value("rev-parse", "HEAD"); err != nil {
		return p, err
	}
	mainRef, err := main.value("symbolic-ref", "HEAD")
	if err != nil || !strings.HasPrefix(mainRef, "refs/heads/") || strings.HasPrefix(mainRef, "refs/heads/task/") {
		return p, errReviewUnavailable
	}
	if p.main, err = main.value("rev-parse", "HEAD"); err != nil {
		return p, err
	}
	if p.base, err = g.value("merge-base", p.head, p.main); err != nil {
		return p, err
	}
	count, err := g.value("rev-list", "--count", p.main+".."+p.head)
	if err != nil {
		return p, err
	}
	if p.ahead, err = strconv.Atoi(count); err != nil {
		return p, err
	}
	if p.staged, err = g.value("write-tree"); err != nil {
		return p, err
	}
	if p.tree, err = g.snapshot(index, p.head); err != nil {
		return p, err
	}
	// Include staged-only changes and files changed by earlier task commits.
	for _, tree := range []string{p.head, p.staged, p.tree} {
		names, err := g.paths("diff", "--no-renames", "--name-only", "-z", p.base, tree, "--")
		if err != nil {
			return p, err
		}
		for _, name := range names {
			if !reviewableProjectPath(name) {
				if tree == p.staged && tree != p.head && tree != p.tree {
					continue
				}
				return p, errReviewUnavailable
			}
			p.paths = append(p.paths, name)
		}
	}
	slices.Sort(p.paths)
	p.paths = slices.Compact(p.paths)
	p.git.index = index
	if _, err = p.git.run(nil, 0, "update-index", "-q", "--refresh"); err != nil {
		return p, err
	}
	if err = p.checkLocalFiles(); err != nil {
		return p, err
	}
	if _, err = p.git.run(nil, 0, "read-tree", "-n", "-u", "-m", p.tree, p.base); err != nil {
		return p, err
	}
	return p, nil
}

// Git may overwrite an ignored file while checking out a tracked path.
// The snapshot index contains every reviewed working file. Anything else on
// disk, including an ignored directory, must survive the checkout.
func (p discardPlan) checkLocalFiles() error {
	writes, err := p.git.paths("diff", "--no-renames", "--name-only", "-z", p.tree, p.base, "--")
	if err != nil || len(writes) == 0 {
		return err
	}
	local, err := p.git.paths("ls-files", "--others", "--directory", "-z")
	if err != nil {
		return err
	}
	for i, name := range local {
		local[i] = strings.TrimSuffix(name, "/")
	}
	slices.Sort(local)
	for _, path := range writes {
		for parent := path; parent != "."; parent = filepath.Dir(parent) {
			if _, found := slices.BinarySearch(local, parent); found {
				return errReviewUnavailable
			}
		}
		i, _ := slices.BinarySearch(local, path+"/")
		if i < len(local) && strings.HasPrefix(local[i], path+"/") {
			return errReviewUnavailable
		}
	}
	return nil
}

func (p discardPlan) apply() error {
	live := p.git
	live.index = ""
	if ref, err := live.value("symbolic-ref", "HEAD"); err != nil || ref != p.branch {
		return errReviewChanged
	}
	if head, err := live.value("rev-parse", "HEAD"); err != nil || head != p.head {
		return errReviewChanged
	}
	// A two-tree checkout checks working files and untracked collisions before
	// writing. The prepared index includes the reviewed new files so Git can
	// remove them without a recursive clean of the worktree.
	if err := p.checkLocalFiles(); err != nil {
		return err
	}
	if _, err := p.git.run(nil, 0, "read-tree", "-u", "-m", p.tree, p.base); err != nil {
		return err
	}
	// Finish or restore this repository if the HTTP client disconnected.
	finish, cancel := context.WithTimeout(context.WithoutCancel(live.ctx), gitSnapshotTimeout)
	defer cancel()
	live.ctx = finish
	p.git.ctx = finish
	if _, err := live.run(nil, 0, "update-ref", "-m", "Discard thread changes", p.branch, p.base, p.head); err != nil {
		_, rollback := p.git.run(nil, 0, "read-tree", "-u", "-m", p.base, p.tree)
		return errors.Join(errReviewChanged, rollback)
	}
	if err := p.index.publish(); err != nil {
		_, refErr := live.run(nil, 0, "update-ref", p.branch, p.head, p.base)
		_, fileErr := p.git.run(nil, 0, "read-tree", "-u", "-m", p.base, p.tree)
		return errors.Join(err, refErr, fileErr)
	}
	return nil
}

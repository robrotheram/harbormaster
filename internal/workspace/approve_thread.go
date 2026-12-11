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

var errStagedChanges = errors.New("staged changes differ from the working files")

type approvalRepository struct {
	task, main              reviewGit
	head, target, tree, ref string
	changed                 []string
	ahead                   int
}

// Hold the project lock across the version check and every Git operation.
// If a later repository fails, a fresh preview skips commits already in Main.
func (m *Manager) approveThread(w http.ResponseWriter, ctx context.Context, id string, req shared.WorktreeReviewRequest) {
	var result shared.WorktreeReview
	err := withProjectLock(ctx, m.project, func() error {
		tmp, err := os.MkdirTemp(reviewTemp(ctx, m.project.Name()), ".review-")
		if err != nil {
			return err
		}
		defer os.RemoveAll(tmp)
		repos := m.cfg.Repositories
		if len(repos) != 1 {
			repos = append([]shared.ProjectRepository{{}}, repos...)
		}
		digest := sha256.New()
		var plans []approvalRepository
		foundPath := false
		for i, repo := range repos {
			rel := m.repositoryDirectory(repo.Name)
			main, task := filepath.Join("main", rel), filepath.Join("worktrees", id, rel)
			if err := validateLinkedCheckout(m.project, main, task); err != nil {
				return err
			}
			info, err := m.project.Lstat(filepath.Join(main, ".git"))
			if err != nil || !info.IsDir() {
				return errReviewUnavailable
			}
			p := approvalRepository{
				main: reviewGit{ctx: ctx, dir: filepath.Join(m.project.Name(), main)},
				task: reviewGit{ctx: ctx, dir: filepath.Join(m.project.Name(), task)},
				ref:  "refs/heads/task/" + id,
			}
			var nested []shared.ProjectRepository
			if len(m.cfg.Repositories) > 1 && rel == "" {
				nested = m.cfg.Repositories
			}
			mainRef, err := p.prepare(filepath.Join(tmp, strconv.Itoa(i)), nested)
			if err != nil {
				return err
			}
			fmt.Fprintf(digest, "%s\x00%s\x00%s\x00%s\x00%s\x00", task, p.head, mainRef, p.target, p.tree)
			base, err := p.task.value("merge-base", p.head, p.target)
			if err != nil {
				return err
			}
			entries, err := p.task.paths("diff", "--no-renames", "--name-status", "-z", base, p.tree, "--")
			if err != nil || len(entries)%2 != 0 {
				return errReviewUnavailable
			}
			for j := 0; j < len(entries); j += 2 {
				path := entries[j+1]
				if !reviewableProjectPath(path) {
					return errReviewUnavailable
				}
				display := filepath.Join(rel, path)
				result.Files = append(result.Files, shared.WorktreeReviewFile{Path: display, Status: entries[j]})
				if req.Path == display {
					out, err := p.task.run(nil, 128<<10, "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color", base, p.tree, "--", path)
					if err != nil {
						return err
					}
					foundPath = true
					result.Patch, result.Truncated = string(out.Data), out.Overflow
				}
			}
			result.CommitsAhead += p.ahead
			result.Uncommitted = result.Uncommitted || len(p.changed) > 0
			if len(p.changed) == 0 && p.ahead == 0 {
				continue
			}
			if base != p.target {
				head := p.head
				if len(p.changed) > 0 {
					head, err = p.task.value("commit-tree", p.tree, "-p", p.head, "-m", "Preview thread changes")
					if err != nil {
						return err
					}
				}
				_, conflicts, err := p.main.mergeTree(p.target, head)
				if err != nil {
					return err
				}
				for _, path := range conflicts {
					result.Conflicts = append(result.Conflicts, filepath.Join(rel, path))
				}
			}
			plans = append(plans, p)
		}
		result.Version = fmt.Sprintf("%x", digest.Sum(nil))
		if req.Version != "" && req.Version != result.Version || req.Path != "" && !foundPath {
			return errReviewChanged
		}
		if req.Action == "approval-preview" {
			return nil
		}
		if len(result.Conflicts) > 0 {
			return errMergeConflict
		}
		if req.Action == "complete-clean" && len(plans) > 0 {
			return errReviewChanged
		}
		for _, p := range plans {
			if err := p.main.checkMergeTarget(p.target); err != nil {
				return err
			}
		}
		for _, p := range plans {
			head := p.head
			if len(p.changed) > 0 {
				head, err = p.task.commitReviewed(p.ref, p.head, p.tree, reviewMessage(req.Message, p.changed), p.changed)
				if err != nil {
					return err
				}
			}
			if err := p.main.mergeReviewed(p.target, head); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		writeReviewFailure(w, err)
		return
	}
	shared.JSON(w, 200, shared.RepositoryView{Review: &result})
}

func (p *approvalRepository) prepare(index string, nested []shared.ProjectRepository) (string, error) {
	ref, err := p.task.value("symbolic-ref", "HEAD")
	if err != nil || ref != p.ref {
		return "", errReviewUnavailable
	}
	mainRef, err := p.main.value("symbolic-ref", "HEAD")
	if err != nil || !strings.HasPrefix(mainRef, "refs/heads/") || strings.HasPrefix(mainRef, "refs/heads/task/") {
		return "", errReviewUnavailable
	}
	if _, err = p.task.idleGitDir(); err != nil {
		return "", err
	}
	if p.head, err = p.task.value("rev-parse", "HEAD"); err != nil {
		return "", err
	}
	if p.target, err = p.main.value("rev-parse", "HEAD"); err != nil {
		return "", err
	}
	if p.tree, err = p.task.snapshot(index, p.head, nested...); err != nil {
		return "", err
	}
	if p.changed, err = p.task.paths("diff", "--no-renames", "--name-only", "-z", p.head, p.tree, "--"); err != nil {
		return "", err
	}
	for _, path := range p.changed {
		if !reviewableProjectPath(path) {
			return "", errReviewUnavailable
		}
	}
	// Preserve staged content if the working copy no longer contains that version.
	staged, err := p.task.paths("diff", "--cached", "--no-renames", "--name-only", "-z", p.head, "--")
	if err != nil {
		return "", err
	}
	if len(staged) > 0 {
		differ, err := p.task.paths("diff", "--cached", "--no-renames", "--name-only", "-z", p.tree, "--")
		if err != nil {
			return "", err
		}
		for _, path := range staged {
			if reviewableProjectPath(path) && slices.Contains(differ, path) {
				return "", errStagedChanges
			}
		}
	}
	count, err := p.task.value("rev-list", "--count", p.target+".."+p.head)
	if err != nil {
		return "", err
	}
	p.ahead, err = strconv.Atoi(count)
	return mainRef, err
}

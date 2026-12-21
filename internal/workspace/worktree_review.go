package workspace

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"agent-workbench/internal/shared"
)

var (
	errReviewChanged     = errors.New("worktree review changed")
	errMainDirty         = errors.New("main checkout has local changes")
	errMergeConflict     = errors.New("worktree merge conflict")
	errReviewUnavailable = errors.New("worktree cannot be reviewed")
)

type reviewGit struct {
	ctx        context.Context
	dir, index string
}

func (g reviewGit) run(input []byte, limit int, args ...string) (*shared.CappedOutput, error) {
	gitDir, index := ".git", g.index
	if session, ok := g.ctx.Value(reviewSessionKey{}).(*reviewSession); ok {
		// Reference publication and worktree lock checks operate on
		// the original linked worktree after the reviewed version is verified.
		if args[0] != "update-ref" && !(args[0] == "rev-parse" && len(args) > 1 && args[1] == "--absolute-git-dir") {
			repo, err := session.repository(g.ctx, g.dir)
			if err != nil {
				return nil, err
			}
			gitDir = repo.gitDir
			if index == "" {
				index = repo.index
			}
		}
	}
	if args[0] == "diff" {
		args = append([]string{"diff", "--no-textconv", "--no-ext-diff"}, args[1:]...)
	}
	flags := []string{"--git-dir=" + gitDir, "--work-tree=.", "--no-replace-objects", "--literal-pathspecs", "-c", "user.name=Harbormaster", "-c", "user.email=workspace@localhost", "-c", "commit.gpgSign=false", "-c", "submodule.recurse=false"}
	return workspaceIndexGit(g.ctx, g.dir, index, input, limit, append(flags, args...)...)
}

func (g reviewGit) value(args ...string) (string, error) {
	out, err := g.run(nil, 4096, args...)
	if err != nil {
		return "", err
	}
	if out.Overflow {
		return "", errReviewUnavailable
	}
	return strings.TrimSpace(string(out.Data)), nil
}

func (g reviewGit) paths(args ...string) ([]string, error) {
	out, err := g.run(nil, 256<<10, args...)
	if err != nil {
		return nil, err
	}
	if out.Overflow {
		return nil, errReviewUnavailable
	}
	if len(out.Data) == 0 {
		return nil, nil
	}
	return strings.Split(strings.TrimSuffix(string(out.Data), "\x00"), "\x00"), nil
}

// A single repository occupies the project root. Otherwise the root has
// its own checkout alongside the configured repositories.
func (m *Manager) reviewRepositories() []shared.ProjectRepository {
	repos := m.cfg.Repositories
	if len(repos) == 1 {
		return repos
	}
	return append([]shared.ProjectRepository{{}}, repos...)
}

func (m *Manager) reviewCheckouts(ctx context.Context, main, task string) (reviewGit, reviewGit, error) {
	if err := validateLinkedCheckout(m.project, main, task); err != nil {
		return reviewGit{}, reviewGit{}, err
	}
	info, err := m.project.Lstat(filepath.Join(main, ".git"))
	if err != nil || !info.IsDir() {
		return reviewGit{}, reviewGit{}, errReviewUnavailable
	}
	return reviewGit{ctx: ctx, dir: filepath.Join(m.project.Name(), main)}, reviewGit{ctx: ctx, dir: filepath.Join(m.project.Name(), task)}, nil
}

func (g reviewGit) commitsAhead(target, head string) (int, error) {
	count, err := g.value("rev-list", "--count", target+".."+head)
	if err != nil {
		return 0, err
	}
	return strconv.Atoi(count)
}

func (m *Manager) reviewWorktree(w http.ResponseWriter, ctx context.Context, dir, mainDir, id string, req shared.WorktreeReviewRequest) {
	var review shared.WorktreeReview
	err := withProjectLock(ctx, m.project, func() error {
		task := reviewGit{ctx: ctx, dir: dir}
		main := reviewGit{ctx: ctx, dir: mainDir}
		ref, err := task.value("symbolic-ref", "HEAD")
		if err != nil || ref != "refs/heads/task/"+id {
			return errReviewUnavailable
		}
		mainRef, err := main.value("symbolic-ref", "HEAD")
		if err != nil || !strings.HasPrefix(mainRef, "refs/heads/") || strings.HasPrefix(mainRef, "refs/heads/task/") {
			return errReviewUnavailable
		}
		head, err := task.value("rev-parse", "HEAD")
		if err != nil {
			return err
		}
		target, err := main.value("rev-parse", "HEAD")
		if err != nil {
			return err
		}
		// The isolated project reader has a read-only root filesystem.
		temp, err := os.MkdirTemp(reviewTemp(ctx, m.project.Name()), ".review-")
		if err != nil {
			return err
		}
		defer os.RemoveAll(temp)
		tree, err := task.snapshot(filepath.Join(temp, "index"), head)
		if err != nil {
			return err
		}
		version := fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join([]string{id, dir, head, mainRef, target, tree}, "\x00"))))
		if req.Version != "" && version != req.Version {
			return errReviewChanged
		}
		review.Version = version
		review.CommitsAhead, err = task.commitsAhead(target, head)
		if err != nil {
			return err
		}
		base := head
		headTree, err := task.value("rev-parse", head+"^{tree}")
		if err != nil {
			return err
		}
		review.Uncommitted = tree != headTree
		if !review.Uncommitted && review.CommitsAhead > 0 {
			base, err = task.value("merge-base", target, head)
			if err != nil {
				return err
			}
		}
		if base != target && !review.Uncommitted && review.CommitsAhead > 0 && req.Action == "status" && req.Path == "" {
			_, review.Conflicts, err = main.mergeTree(target, head)
			if err != nil {
				return err
			}
		}
		entries, err := task.paths("diff", "--no-renames", "--name-status", "-z", base, tree, "--")
		if err != nil {
			return err
		}
		if len(entries)%2 != 0 {
			return errReviewUnavailable
		}
		var paths []string
		for len(entries) > 0 {
			status, path := entries[0], entries[1]
			entries = entries[2:]
			if !reviewableProjectPath(path) {
				return errReviewUnavailable
			}
			paths = append(paths, path)
			review.Files = append(review.Files, shared.WorktreeReviewFile{Path: path, Status: status})
		}
		switch req.Action {
		case "status":
			if req.Path != "" {
				if !slices.Contains(paths, req.Path) {
					return errReviewChanged
				}
				out, err := task.run(nil, 128<<10, "diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color", base, tree, "--", req.Path)
				if err != nil {
					return err
				}
				review.Patch = string(out.Data)
				review.Truncated = out.Overflow
			}
		case "commit":
			if !review.Uncommitted {
				return errReviewChanged
			}
			message := reviewMessage(req.Message, paths)
			_, err = task.commitReviewed(ref, head, tree, message, paths)
			return err
		case "merge", "merge-complete":
			if review.Uncommitted || review.CommitsAhead == 0 {
				return errReviewChanged
			}
			return main.mergeReviewed(target, head)
		}
		return nil
	})
	if err != nil {
		writeReviewFailure(w, err)
		return
	}
	shared.JSON(w, 200, shared.RepositoryView{Review: &review})
}

// Build the proposed tree without changing the user's index. Ignore the same
// private paths that checkout browsing excludes, including untracked files.
func (g reviewGit) snapshot(index, head string, nested ...shared.ProjectRepository) (string, error) {
	modified, err := g.paths("diff", "--no-ext-diff", "--no-renames", "--name-only", "-z", head, "--")
	if err != nil {
		return "", err
	}
	untracked, err := g.paths("ls-files", "--others", "--exclude-standard", "-z")
	if err != nil {
		return "", err
	}
	var names bytes.Buffer
	for _, p := range append(modified, untracked...) {
		dir, _, _ := strings.Cut(p, "/")
		if reviewableProjectPath(p) && !slices.ContainsFunc(nested, func(r shared.ProjectRepository) bool { return r.Name == dir }) {
			names.WriteString(p)
			names.WriteByte(0)
		}
	}
	g.index = index
	if _, err = g.run(nil, 0, "read-tree", head); err != nil {
		return "", err
	}
	if names.Len() > 0 {
		if _, err = g.run(names.Bytes(), 0, "update-index", "--add", "--remove", "--replace", "-z", "--stdin"); err != nil {
			return "", err
		}
	}
	return g.value("write-tree")
}

func (g reviewGit) idleGitDir() (string, error) {
	dir, err := g.value("rev-parse", "--absolute-git-dir")
	if err != nil {
		return "", err
	}
	for _, marker := range []string{"MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer", "BISECT_START"} {
		if _, err := os.Lstat(filepath.Join(dir, marker)); !os.IsNotExist(err) {
			return "", errReviewUnavailable
		}
	}
	return dir, nil
}

// Prepare a replacement index while holding Git's ordinary index lock.
type reviewIndex struct {
	git  reviewGit
	dest string
}

func (g reviewGit) lockIndex() (*reviewIndex, error) {
	dir, err := g.idleGitDir()
	if err != nil {
		return nil, err
	}
	dest := filepath.Join(dir, "index")
	lock, err := os.OpenFile(dest+".lock", os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return nil, err
	}
	g.index = lock.Name()
	index := &reviewIndex{git: g, dest: dest}
	src, err := os.Open(dest)
	if err == nil {
		_, err = io.Copy(lock, src)
		_ = src.Close()
	}
	closeErr := lock.Close()
	if err = errors.Join(err, closeErr); err != nil {
		index.release()
		return nil, err
	}
	return index, nil
}

func (i *reviewIndex) resetPaths(tree string, paths []string) error {
	if len(paths) == 0 {
		return nil
	}
	_, err := i.git.run([]byte(strings.Join(paths, "\x00")+"\x00"), 0, "reset", "-q", tree, "--pathspec-from-file=-", "--pathspec-file-nul")
	return err
}
func (i *reviewIndex) release() {
	if i.git.index != "" {
		_ = os.Remove(i.git.index)
		i.git.index = ""
	}
}
func (i *reviewIndex) publish() error {
	if err := os.Rename(i.git.index, i.dest); err != nil {
		return err
	}
	i.git.index = ""
	return nil
}

// Publish exactly the previewed tree and preserve staging outside its paths.
func (g reviewGit) commitReviewed(ref, head, tree, message string, paths []string) (string, error) {
	index, err := g.lockIndex()
	if err != nil {
		return "", err
	}
	defer index.release()
	if err = index.resetPaths(tree, paths); err != nil {
		return "", err
	}
	commit, err := g.value("commit-tree", tree, "-p", head, "-m", message)
	if err != nil {
		return "", err
	}
	if _, err = g.run(nil, 0, "update-ref", "-m", "commit: "+message, ref, commit, head); err != nil {
		return "", errReviewChanged
	}
	return commit, index.publish()
}

// Git emits the result tree followed by NUL-separated conflicting paths.
func (g reviewGit) mergeTree(target, head string) (string, []string, error) {
	out, err := g.run(nil, 256<<10, "merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", target, head)
	if out.Overflow {
		return "", nil, errReviewUnavailable
	}
	entries := strings.Split(strings.TrimSuffix(string(out.Data), "\x00"), "\x00")
	if err == nil {
		return entries[0], nil, nil
	}
	var exit *exec.ExitError
	if !errors.As(err, &exit) || exit.ExitCode() != 1 || len(entries) < 2 {
		return "", nil, errReviewUnavailable
	}
	for _, name := range entries[1:] {
		if !reviewableProjectPath(name) {
			return "", nil, errReviewUnavailable
		}
	}
	return "", entries[1:], nil
}

func (g reviewGit) checkMergeTarget(target string) error {
	if _, err := g.idleGitDir(); err != nil {
		return err
	}
	if _, err := g.run(nil, 0, "diff", "--quiet", target, "--"); err != nil {
		return errMainDirty
	}
	if _, err := g.run(nil, 0, "diff", "--cached", "--quiet", target, "--"); err != nil {
		return errMainDirty
	}
	return nil
}

// Resolve divergent histories in Git's object database before touching Main.
// Conflicts leave neither conflict markers nor an interrupted merge in Main.
func (g reviewGit) mergeReviewed(target, head string) error {
	next, err := g.prepareMerge(target, head)
	if err != nil {
		return err
	}
	return g.publishMerge(target, next)
}

func (g reviewGit) prepareMerge(target, head string) (string, error) {
	base, err := g.value("merge-base", target, head)
	if err != nil || base == target {
		return head, err
	}
	tree, conflicts, err := g.mergeTree(target, head)
	if err != nil {
		return "", err
	}
	if len(conflicts) > 0 {
		return "", errMergeConflict
	}
	return g.value("commit-tree", tree, "-p", target, "-p", head, "-m", "Merge thread changes into project")
}

func (g reviewGit) publishMerge(target, next string) error {
	if err := g.checkMergeTarget(target); err != nil {
		return err
	}
	if current, err := g.value("rev-parse", "HEAD"); err != nil || current != target {
		return errReviewChanged
	}
	if _, err := g.run(nil, 0, "merge", "--ff-only", "--no-edit", "--no-autostash", "--no-overwrite-ignore", next); err != nil {
		return errMainDirty
	}
	return nil
}

func writeReviewFailure(w http.ResponseWriter, err error) {
	code := "WORKTREE_REVIEW_UNAVAILABLE"
	switch {
	case errors.Is(err, errReviewChanged):
		code = "WORKTREE_REVIEW_CHANGED"
	case errors.Is(err, errStagedChanges):
		code = "WORKTREE_STAGED_CHANGES"
	case errors.Is(err, errMainDirty):
		code = "WORKTREE_MAIN_DIRTY"
	case errors.Is(err, errMergeConflict):
		code = "WORKTREE_MERGE_CONFLICT"
	}
	shared.Error(w, 409, code)
}

func reviewMessage(message string, paths []string) string {
	if msg := strings.TrimSpace(message); msg != "" {
		return msg
	}
	if len(paths) == 1 {
		return "Update " + paths[0]
	}
	return fmt.Sprintf("Update %d files", len(paths))
}

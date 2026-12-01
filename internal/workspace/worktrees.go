package workspace

import (
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"agent-workbench/internal/shared"
	"golang.org/x/sys/unix"
)

type checkoutKey struct{}
type checkout struct {
	id   string
	root *os.Root
}

func (m *Manager) checkout(ctx context.Context) checkout {
	if tree, ok := ctx.Value(checkoutKey{}).(checkout); ok {
		return tree
	}
	return checkout{root: m.root}
}

// Every worker mounts the same project at the same absolute path. Git records
// both sides of that path in the linked checkout and the common repository.
func openProject(ctx context.Context, dir string) (*os.Root, error) {
	if !filepath.IsAbs(dir) {
		return nil, errors.New("project mount must be absolute")
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	err = withProjectLock(ctx, root, func() error {
		for _, name := range []string{"main", "worktrees"} {
			if err := root.Mkdir(name, 0700); err != nil && !errors.Is(err, os.ErrExist) {
				return err
			}
			info, err := root.Lstat(name)
			if err != nil || !info.IsDir() {
				return errors.New("invalid project directory")
			}
		}
		main := filepath.Join(dir, "main")
		if _, err := root.Lstat("main/.git"); os.IsNotExist(err) {
			if _, err = workspaceGit(ctx, main, nil, 0, "init", "--quiet", "--initial-branch=main", "--template="); err != nil {
				return err
			}
		}
		info, err := root.Lstat("main/.git")
		if err != nil || !info.IsDir() {
			return errors.New("invalid project repository")
		}
		if _, err := workspaceGit(ctx, main, nil, 0, "rev-parse", "--verify", "HEAD^{commit}"); err == nil {
			return nil
		}
		// Only seed an unborn branch. Never replace a damaged or detached HEAD.
		ref, err := workspaceGit(ctx, main, nil, 256, "symbolic-ref", "HEAD")
		if err != nil || ref.Overflow {
			return errors.New("invalid project HEAD")
		}
		branch := strings.TrimSpace(string(ref.Data))
		empty, err := workspaceGit(ctx, main, nil, 128, "mktree")
		if err != nil {
			return err
		}
		commit, err := workspaceGit(ctx, main, nil, 128, "-c", "user.name=Harbormaster", "-c", "user.email=workspace@localhost", "commit-tree", strings.TrimSpace(string(empty.Data)), "-m", "Initialize project")
		if err != nil {
			return err
		}
		_, err = workspaceGit(ctx, main, nil, 0, "update-ref", branch, strings.TrimSpace(string(commit.Data)), "")
		return err
	})
	if err != nil {
		root.Close()
		return nil, err
	}
	return root, nil
}

func withProjectLock(ctx context.Context, root *os.Root, fn func() error) error {
	dir, err := root.OpenFile(".worktrees.lock", os.O_RDWR|os.O_CREATE|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0600)
	if err != nil {
		return err
	}
	defer dir.Close()
	info, err := dir.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return errors.New("invalid project lock")
	}
	for {
		err := unix.Flock(int(dir.Fd()), unix.LOCK_EX|unix.LOCK_NB)
		if err == nil {
			return fn()
		}
		if !errors.Is(err, unix.EWOULDBLOCK) {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(25 * time.Millisecond):
		}
	}
}

func (m *Manager) taskCheckout(ctx context.Context, id string, create bool) (*os.Root, error) {
	if m.project == nil || !shared.ValidID(id) {
		return nil, errors.New("project checkout unavailable")
	}
	if id == "main" && !create {
		return openCheckoutDirectory(m.project, "main")
	}
	if !strings.HasPrefix(id, "work_") {
		return nil, errors.New("invalid work item")
	}
	name := filepath.Join("worktrees", id)
	if create {
		err := withProjectLock(ctx, m.project, func() error {
			main := filepath.Join(m.project.Name(), "main")
			dest := filepath.Join(m.project.Name(), name)
			info, err := m.project.Lstat(name)
			if err == nil {
				if !info.IsDir() {
					return errors.New("invalid checkout directory")
				}
				return validateLinkedCheckout(m.project, name)
			}
			if !os.IsNotExist(err) {
				return err
			}
			_, err = workspaceGit(ctx, main, nil, 0, "worktree", "add", "--quiet", "-b", "task/"+id, dest, "HEAD")
			return err
		})
		if err != nil {
			return nil, err
		}
	}
	return openCheckoutDirectory(m.project, name)
}

func (m *Manager) checkoutHandler(fn http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("work")
		root, err := m.taskCheckout(r.Context(), id, false)
		if err != nil {
			shared.Error(w, 404, "WORKTREE_UNAVAILABLE")
			return
		}
		defer root.Close()
		fn(w, r.WithContext(context.WithValue(r.Context(), checkoutKey{}, checkout{id, root})))
	}
}

func (m *Manager) terminalDirectory() string {
	if m.project != nil {
		return filepath.Join(m.project.Name(), "main")
	}
	return m.root.Name()
}

// Verify the opened directory against a no-follow traversal before exposing
// its contents. Another worker may be renaming files on the same volume.
func openCheckoutDirectory(project *os.Root, name string) (*os.Root, error) {
	dir, err := openReviewDirectory(project, name)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	root, err := project.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	target, err := root.Stat(".")
	expected, statErr := dir.Stat()
	if err != nil || statErr != nil || !os.SameFile(expected, target) {
		root.Close()
		return nil, errors.New("checkout directory changed")
	}
	return root, nil
}

// Git stores a pointer in each linked checkout and a reverse pointer in the
// common repository. Verify both before resuming an existing working tree.
func validateLinkedCheckout(project *os.Root, name string) error {
	read := func(path string) (string, error) {
		f, err := openReviewFile(project, path)
		if err != nil {
			return "", err
		}
		defer f.Close()
		info, err := f.Stat()
		if err != nil || !info.Mode().IsRegular() || info.Size() > 4096 {
			return "", errors.New("invalid worktree pointer")
		}
		data, err := io.ReadAll(io.LimitReader(f, 4097))
		if err != nil || len(data) > 4096 {
			return "", errors.New("invalid worktree pointer")
		}
		return strings.TrimSuffix(string(data), "\n"), nil
	}
	resolve := func(dir, ref string) string {
		if filepath.IsAbs(ref) {
			return filepath.Clean(ref)
		}
		return filepath.Join(project.Name(), dir, ref)
	}
	pointer, err := read(filepath.Join(name, ".git"))
	if err != nil {
		return err
	}
	ref, ok := strings.CutPrefix(pointer, "gitdir: ")
	registry := filepath.Join("main", ".git", "worktrees")
	target := resolve(name, ref)
	if !ok || filepath.Dir(target) != filepath.Join(project.Name(), registry) {
		return errors.New("worktree belongs to a different repository")
	}
	entry := filepath.Join(registry, filepath.Base(target))
	back, err := read(filepath.Join(entry, "gitdir"))
	if err != nil || resolve(entry, back) != filepath.Join(project.Name(), name, ".git") {
		return errors.New("worktree registration mismatch")
	}
	common, err := read(filepath.Join(entry, "commondir"))
	if err != nil || resolve(entry, common) != filepath.Join(project.Name(), "main", ".git") {
		return errors.New("invalid common repository")
	}
	return nil
}

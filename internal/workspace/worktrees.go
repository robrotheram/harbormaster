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

var errCloneRequiresWorker = errors.New("remote clone requires a worker with egress")
var errCloneFailed = errors.New("could not clone the project repository")

func writeCheckoutError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errCloneRequiresWorker):
		shared.Error(w, 409, "REPOSITORY_CLONE_REQUIRES_WORKER")
	case errors.Is(err, errCloneFailed):
		shared.Error(w, 409, "REPOSITORY_CLONE_FAILED")
	default:
		shared.Error(w, 404, "WORKTREE_UNAVAILABLE")
	}
}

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
func openProject(ctx context.Context, dir string, repositories ...shared.ProjectRepository) (*os.Root, error) {
	if !filepath.IsAbs(dir) {
		return nil, errors.New("project mount must be absolute")
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	err = withProjectLock(ctx, root, func() error {
		names := []string{"worktrees"}
		if len(repositories) != 1 {
			names = append(names, "main")
		}
		for _, name := range names {
			if err := root.Mkdir(name, 0700); err != nil && !errors.Is(err, os.ErrExist) {
				return err
			}
			info, err := root.Lstat(name)
			if err != nil || !info.IsDir() {
				return errors.New("invalid project directory")
			}
		}
		if len(repositories) == 1 {
			return nil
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
		return seedRepository(ctx, main)
	})
	if err != nil {
		root.Close()
		return nil, err
	}
	return root, nil
}

func withProjectLock(ctx context.Context, root *os.Root, fn func() error) error {
	flags := os.O_RDWR | os.O_CREATE
	if session, ok := ctx.Value(reviewSessionKey{}).(*reviewSession); ok && session.readOnly {
		flags = os.O_RDONLY
	}
	dir, err := root.OpenFile(".worktrees.lock", flags|unix.O_NOFOLLOW|unix.O_NONBLOCK, 0600)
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
	return m.checkoutWithTargets(ctx, id, create, nil)
}
func (m *Manager) checkoutWithTargets(ctx context.Context, id string, create bool, targets map[string]string) (*os.Root, error) {
	if m.project == nil || !shared.ValidID(id) || !shared.ValidReviewTargets(targets) {
		return nil, errors.New("project checkout unavailable")
	}
	if len(m.cfg.Repositories) > 0 && !m.readOnlyProject {
		if err := withProjectLock(ctx, m.project, func() error { return m.ensureRepositories(ctx) }); err != nil {
			return nil, err
		}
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
			rootName := ""
			if len(m.cfg.Repositories) == 1 {
				rootName = m.cfg.Repositories[0].Name
			}
			if err := ensureLinkedCheckout(ctx, m.project, "main", name, id, targets[rootName]); err != nil {
				return err
			}
			if len(m.cfg.Repositories) == 1 {
				return nil
			}
			for _, repository := range m.cfg.Repositories {
				if err := ensureLinkedCheckout(ctx, m.project, filepath.Join("main", repository.Name), filepath.Join(name, repository.Name), id, targets[repository.Name]); err != nil {
					return err
				}
			}
			return nil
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
			writeCheckoutError(w, err)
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
func validateLinkedCheckout(project *os.Root, main, name string) error {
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
	registry := filepath.Join(main, ".git", "worktrees")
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
	if err != nil || resolve(entry, common) != filepath.Join(project.Name(), main, ".git") {
		return errors.New("invalid common repository")
	}
	return nil
}

func seedRepository(ctx context.Context, main string) error {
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
}

func ensureLinkedCheckout(ctx context.Context, project *os.Root, main, dest, id, target string) error {
	if info, err := project.Lstat(dest); err == nil {
		if !info.IsDir() {
			return errors.New("invalid checkout directory")
		}
		return validateLinkedCheckout(project, main, dest)
	} else if !os.IsNotExist(err) {
		return err
	}
	dir := filepath.Join(project.Name(), main)
	branch := "task/" + id
	args := []string{"worktree", "add", "--quiet"}
	if _, err := workspaceGit(ctx, dir, nil, 0, "show-ref", "--verify", "--quiet", "refs/heads/"+branch); err == nil {
		args = append(args, filepath.Join(project.Name(), dest), branch)
	} else {
		start := "HEAD"
		if target != "" {
			start = "refs/heads/" + target
			if _, err := workspaceGit(ctx, dir, nil, 0, "show-ref", "--verify", "--quiet", start); err != nil {
				return errReviewUnavailable
			}
		}
		args = append(args, "--no-track", "-b", branch, filepath.Join(project.Name(), dest), start)
	}
	_, err := workspaceGit(ctx, dir, nil, 0, args...)
	return err
}

// Publish a complete repository under the volume lock. Workers resuming a
// partial set keep the repositories and task branches already created.
func (m *Manager) ensureRepositories(ctx context.Context) error {
	if !shared.ValidProjectRepositories(m.cfg.Repositories) {
		return errors.New("invalid project repositories")
	}
	for _, repo := range m.cfg.Repositories {
		dest := filepath.Join("main", m.repositoryDirectory(repo.Name))
		if info, err := m.project.Lstat(dest); err == nil {
			git, err := m.project.Lstat(filepath.Join(dest, ".git"))
			if !info.IsDir() || err != nil || !git.IsDir() {
				return errors.New("project repository directory conflict")
			}
			continue
		} else if !os.IsNotExist(err) {
			return err
		}
		if err := m.initializeRepository(ctx, repo, dest); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) initializeRepository(ctx context.Context, repo shared.ProjectRepository, dest string) error {
	temp, err := os.MkdirTemp(m.project.Name(), ".repository-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(temp)
	if repo.Remote != "" {
		if m.cfg.EgressURL == "" {
			return errCloneRequiresWorker
		}
		_, err = workspaceGit(ctx, temp, nil, 0, "-c", "http.proxy=http://127.0.0.1:8099", "-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "clone", "--template=", "--", repo.Remote, ".")
		if err != nil {
			return errCloneFailed
		}
	} else {
		_, err = workspaceGit(ctx, temp, nil, 0, "init", "--quiet", "--initial-branch=main", "--template=")
	}
	if err != nil {
		return err
	}
	if err = seedRepository(ctx, temp); err != nil {
		return err
	}
	return m.project.Rename(filepath.Base(temp), dest)
}

func (m *Manager) repositoryDirectory(name string) string {
	if len(m.cfg.Repositories) == 1 {
		return ""
	}
	return name
}

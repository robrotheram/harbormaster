package workspace

import (
	"agent-workbench/internal/shared"
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

func (m *Manager) repositoryView(w http.ResponseWriter, r *http.Request) {
	var q shared.RepositoryQuery
	if !shared.Decode(w, r, &q, shared.RepositoryQueryWireLimit) {
		return
	}
	if !q.Valid() {
		shared.Error(w, 400, "INVALID_REQUEST")
		return
	}
	if q.Candidate != nil {
		if err := withReviewSession(r.Context(), true, func(ctx context.Context) { m.featureCandidate(w, ctx, *q.Candidate) }); err != nil {
			writeReviewFailure(w, err)
		}
		return
	}
	if q.Review != nil || q.Commit != "" {
		err := withReviewSession(r.Context(), m.readOnlyProject, func(ctx context.Context) { m.serveRepositoryView(w, r.WithContext(ctx), q) })
		if err != nil {
			writeReviewFailure(w, err)
		}
		return
	}
	m.serveRepositoryView(w, r, q)
}

func (m *Manager) serveRepositoryView(w http.ResponseWriter, r *http.Request, q shared.RepositoryQuery) {
	id := r.PathValue("work")
	ctx, cancel := context.WithTimeout(r.Context(), gitSnapshotTimeout)
	defer cancel()
	if q.Review != nil && q.Review.Action == "edit" {
		m.editWorktreeFile(w, ctx, id, *q.Review)
		return
	}
	tree, err := m.taskCheckout(ctx, id, false)
	if err != nil {
		writeCheckoutError(w, err)
		return
	}
	defer tree.Close()
	if q.Review != nil && q.Review.ThreadMerge() {
		if id == "main" {
			shared.Error(w, 400, "INVALID_REQUEST")
			return
		}
		m.approveThread(w, ctx, id, *q.Review)
		return
	}
	if q.Review != nil && (q.Review.Action == "discard" || q.Review.Action == "discard-preview") {
		if id == "main" {
			shared.Error(w, 400, "INVALID_REQUEST")
			return
		}
		m.discardThread(w, ctx, id, *q.Review)
		return
	}
	matched := len(m.cfg.Repositories) == 0 && q.Repository == ""
	for _, repo := range m.cfg.Repositories {
		if repo.Name == q.Repository {
			matched = true
			break
		}
	}
	if !matched {
		shared.Error(w, 404, "REPOSITORY_UNAVAILABLE")
		return
	}
	relative := m.repositoryDirectory(q.Repository)
	dir := filepath.Join(tree.Name(), relative)
	main := filepath.Join("main", relative)
	rel, _ := filepath.Rel(m.project.Name(), dir)
	if id != "main" {
		if err = validateLinkedCheckout(m.project, main, rel); err != nil {
			shared.Error(w, 404, "WORKTREE_UNAVAILABLE")
			return
		}
	}
	git, err := m.project.Lstat(filepath.Join(main, ".git"))
	if err != nil || !git.IsDir() {
		shared.Error(w, 404, "REPOSITORY_UNAVAILABLE")
		return
	}
	// Validate the checkout's directory components before using Git.
	checked, err := openCheckoutDirectory(m.project, rel)
	if err != nil {
		shared.Error(w, 404, "REPOSITORY_UNAVAILABLE")
		return
	}
	defer checked.Close()
	if q.Review != nil {
		if id == "main" {
			shared.Error(w, 400, "INVALID_REQUEST")
			return
		}
		m.reviewWorktree(w, ctx, dir, filepath.Join(m.project.Name(), main), id, *q.Review)
		return
	}
	if q.Files {
		m.listReviewFiles(w, r.WithContext(context.WithValue(ctx, checkoutKey{}, checkout{id, checked})))
		return
	}
	var view shared.RepositoryView
	if q.Compare {
		if m.cfg.EgressURL == "" {
			shared.Error(w, 409, "REMOTE_CHECK_REQUIRES_WORKER")
			return
		}
		view, err = compareRemote(ctx, dir, filepath.Join(m.project.Name(), main, ".git", "objects"), q.Branch)
		if err != nil {
			shared.Error(w, 409, "REMOTE_CHECK_FAILED")
			return
		}
	} else if q.Remote != nil {
		if id != "main" {
			shared.Error(w, 400, "INVALID_REQUEST")
			return
		}
		err = withProjectLock(ctx, m.project, func() error { return setOrigin(ctx, dir, *q.Remote) })
	} else {
		view, err = readRepository(ctx, dir, q)
	}
	if err != nil {
		shared.Error(w, 409, "REPOSITORY_VIEW_UNAVAILABLE")
		return
	}
	shared.JSON(w, 200, view)
}

func setOrigin(ctx context.Context, dir, remote string) error {
	current, err := workspaceGit(ctx, dir, nil, 2048, "remote")
	if err != nil || current.Overflow {
		return errors.New("invalid remotes")
	}
	exists := false
	for _, name := range strings.Fields(string(current.Data)) {
		if name == "origin" {
			exists = true
		}
	}
	if !exists && remote == "" {
		return nil
	}
	args := []string{"remote", "add", "origin", remote}
	if exists {
		if remote == "" {
			args = []string{"remote", "remove", "origin"}
		} else {
			args = []string{"remote", "set-url", "origin", remote}
		}
	}
	_, err = workspaceGit(ctx, dir, nil, 0, args...)
	return err
}

func readRepository(ctx context.Context, dir string, q shared.RepositoryQuery) (shared.RepositoryView, error) {
	var v shared.RepositoryView
	run := func(limit int, args ...string) (*shared.CappedOutput, error) {
		if session, ok := ctx.Value(reviewSessionKey{}).(*reviewSession); ok {
			repo, err := session.repository(ctx, dir)
			if err != nil {
				return nil, err
			}
			return workspaceIndexGit(ctx, dir, repo.index, nil, limit, append([]string{"--git-dir=" + repo.gitDir, "--work-tree=.", "--no-replace-objects", "--literal-pathspecs"}, args...)...)
		}
		return workspaceGit(ctx, dir, nil, limit, append([]string{"--no-replace-objects", "--literal-pathspecs"}, args...)...)
	}
	if q.Commit != "" {
		if _, err := run(0, "merge-base", "--is-ancestor", q.Commit, "HEAD"); err != nil {
			return v, err
		}
		args := []string{"diff-tree", "--root", "--no-commit-id", "--no-renames", "--no-ext-diff", "--no-textconv", "-r"}
		// Compare merges with their first parent; show the empty tree for a root commit.
		parent, err := run(128, "rev-parse", "--verify", q.Commit+"^1")
		revisions := []string{}
		if err == nil {
			revisions = append(revisions, strings.TrimSpace(string(parent.Data)))
		}
		revisions = append(revisions, q.Commit, "--")
		names := append(append([]string{}, args...), "--name-only", "-z")
		names = append(names, revisions...)
		if q.Path != "" {
			// Git interprets a directory pathspec recursively. Only expose a diff
			// when this exact path is the sole matching changed file.
			matching, err := run(len(q.Path)+1, append(names, q.Path)...)
			if err != nil || matching.Overflow || string(matching.Data) != q.Path+"\x00" {
				return v, errors.New("changed file unavailable")
			}
			args = append(args, "--patch", "--no-color")
			args = append(args, revisions...)
			args = append(args, q.Path)
		} else {
			args = names
		}
		out, err := run(128<<10, args...)
		if err != nil {
			return v, err
		}
		v.Truncated = out.Overflow
		if q.Path != "" {
			v.Patch = string(out.Data)
		} else {
			paths := strings.Split(string(out.Data), "\x00")
			for _, p := range paths[:len(paths)-1] {
				if reviewableProjectPath(p) {
					v.Paths = append(v.Paths, p)
				}
			}
		}
		return v, nil
	}
	out, err := run(128<<10, "log", "--topo-order", "--no-decorate", "--no-show-signature", "--format=%H%x00%s%x00%an%x00%aI%x00%P", "-z", "--max-count=41", "--skip="+strconv.Itoa(q.Offset), "HEAD", "--")
	if err != nil {
		return v, err
	}
	fields := strings.Split(string(out.Data), "\x00")
	for len(fields) >= 6 && len(v.Commits) < 40 {
		v.Commits = append(v.Commits, shared.RepositoryCommit{ID: fields[0], Subject: fields[1], Author: fields[2], Date: fields[3], Parents: strings.Fields(fields[4])})
		fields = fields[5:]
	}
	v.More = len(fields) >= 6
	v.Truncated = out.Overflow
	if remote, err := run(2048, "config", "--local", "--no-includes", "--get", "remote.origin.url"); err == nil && !remote.Overflow {
		value := strings.TrimSpace(string(remote.Data))
		if shared.ValidRepositoryRemote(value) {
			v.Remote = value
		}
	}
	if upstream, err := run(512, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"); err == nil && !upstream.Overflow {
		if counts, err := run(128, "rev-list", "--left-right", "--count", "HEAD...@{upstream}", "--"); err == nil {
			if n, _ := fmt.Sscan(string(counts.Data), &v.Ahead, &v.Behind); n == 2 {
				v.Tracking = strings.TrimSpace(string(upstream.Data))
			}
		}
	}
	return v, nil
}

// Fetch into a fresh scratch repository so comparing never updates local refs,
// credentials, or worktrees. The worker egress gateway authorizes the host.
func compareRemote(ctx context.Context, dir, objects, branch string) (shared.RepositoryView, error) {
	var v shared.RepositoryView
	url, err := workspaceGit(ctx, dir, nil, 2048, "config", "--local", "--no-includes", "--get", "remote.origin.url")
	if err != nil {
		return v, err
	}
	remote := strings.TrimSpace(string(url.Data))
	if url.Overflow || remote == "" || !shared.ValidRepositoryRemote(remote) {
		return v, errors.New("unsupported origin")
	}
	local, err := workspaceGit(ctx, dir, nil, 128, "rev-parse", "--verify", "HEAD^{commit}")
	if err != nil {
		return v, err
	}
	temp, err := os.MkdirTemp("", "project-compare-")
	if err != nil {
		return v, err
	}
	defer os.RemoveAll(temp)
	if _, err = workspaceGit(ctx, temp, nil, 0, "init", "--bare", "--template="); err != nil {
		return v, err
	}
	ref := "HEAD"
	if branch != "" {
		ref = "refs/heads/" + branch
	}
	args := []string{"-c", "http.proxy=http://127.0.0.1:8099", "-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "fetch", "--no-tags", "--no-recurse-submodules", "--filter=tree:0", "--", remote, ref}
	if _, err = workspaceGit(ctx, temp, nil, 0, args...); err != nil {
		return v, err
	}
	head, err := workspaceGit(ctx, temp, nil, 128, "rev-parse", "--verify", "FETCH_HEAD^{commit}")
	if err != nil {
		return v, err
	}
	if err = os.WriteFile(filepath.Join(temp, "objects/info/alternates"), []byte(objects+"\n"), 0600); err != nil {
		return v, err
	}
	v.RemoteHead = strings.TrimSpace(string(head.Data))
	counts, err := workspaceGit(ctx, temp, nil, 128, "rev-list", "--left-right", "--count", strings.TrimSpace(string(local.Data))+"..."+v.RemoteHead, "--")
	if err != nil {
		return v, err
	}
	if _, err = fmt.Sscan(string(counts.Data), &v.Ahead, &v.Behind); err != nil {
		return v, err
	}
	v.CheckedAt = time.Now().UTC().Format(time.RFC3339)
	return v, nil
}

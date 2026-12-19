package workspace

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
)

func gitValue(t *testing.T, dir string, args ...string) string {
	t.Helper()
	out, err := (reviewGit{ctx: t.Context(), dir: dir}).value(args...)
	if err != nil {
		t.Fatal(args, err)
	}
	return out
}

func reviewCheckout(t *testing.T) (string, []shared.ProjectRepository, *os.Root) {
	t.Helper()
	project := t.TempDir()
	repos := []shared.ProjectRepository{{Name: "web"}, {Name: "research"}}
	root, err := openProject(t.Context(), project, repos...)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { root.Close() })
	manager := Manager{project: root, cfg: Config{Repositories: repos}}
	checkout, err := manager.taskCheckout(t.Context(), "work_example", true)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { checkout.Close() })
	return project, repos, checkout
}

func writeReviewFile(t *testing.T, dir, name, value string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte(value), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestWorktreeReviewCommitAndMerge(t *testing.T) {
	t.Parallel()
	project, repos, checkout := reviewCheckout(t)
	task := filepath.Join(checkout.Name(), "research")
	main := filepath.Join(project, "main", "research")
	review := func(req shared.WorktreeReviewRequest, problem string) shared.WorktreeReview {
		t.Helper()
		res := httptest.NewRecorder()
		in := shared.ProjectBrowseRequest{Repositories: repos, Checkout: "work_example", Action: "repository", Query: shared.RepositoryQuery{Repository: "research", Review: &req}}
		mode := "project-browse"
		if in.ReadOnly() {
			mode = "project-browse-read"
		}
		BrowseProjectMode(project, mode, in, res)
		if problem != "" {
			if res.Code != 409 || !strings.Contains(res.Body.String(), problem) {
				t.Fatalf("want %s, got %d %s", problem, res.Code, res.Body.String())
			}
			return shared.WorktreeReview{}
		}
		var result shared.RepositoryView
		if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &result) != nil || result.Review == nil {
			t.Fatal(res.Code, res.Body.String())
		}
		return *result.Review
	}
	status := func() shared.WorktreeReview { return review(shared.WorktreeReviewRequest{Action: "status"}, "") }
	act := func(action, version, message, problem string) {
		review(shared.WorktreeReviewRequest{Action: action, Version: version, Message: message}, problem)
	}
	// Repository-local attributes normally suppress the patch for this file.
	if err := os.MkdirAll(filepath.Join(main, ".git", "info"), 0700); err != nil {
		t.Fatal(err)
	}
	writeReviewFile(t, main, ".git/info/attributes", "*.md -diff\n")
	writeReviewFile(t, task, "report.md", "first")
	writeReviewFile(t, task, ".env", "private")
	gitValue(t, task, "add", ".env")
	writeReviewFile(t, filepath.Join(checkout.Name(), "web"), "index.html", "separate")
	s := status()
	if !s.Uncommitted || !slices.Equal(s.Files, []shared.WorktreeReviewFile{{Path: "report.md", Status: "A"}}) {
		t.Fatal(s)
	}
	patch := review(shared.WorktreeReviewRequest{Action: "status", Path: "report.md", Version: s.Version}, "")
	if !strings.Contains(patch.Patch, "+first") {
		t.Fatal(patch)
	}
	writeReviewFile(t, task, "report.md", "second")
	act("commit", s.Version, "", "WORKTREE_REVIEW_CHANGED")
	s = status()
	act("commit", s.Version, "   ", "")
	act("commit", s.Version, "", "WORKTREE_REVIEW_CHANGED")
	if got := gitValue(t, task, "log", "-1", "--format=%s"); got != "Update report.md" {
		t.Fatal(got)
	}
	if got := gitValue(t, task, "diff", "--cached", "--name-only"); got != ".env" {
		t.Fatal("staging changed", got)
	}
	if got := gitValue(t, task, "ls-tree", "--name-only", "HEAD"); got != "report.md" {
		t.Fatal(got)
	}
	if _, err := os.Stat(filepath.Join(main, "report.md")); !os.IsNotExist(err) {
		t.Fatal("commit wrote main")
	}
	s = status()
	if s.Uncommitted || s.CommitsAhead != 1 || !slices.Equal(s.Files, []shared.WorktreeReviewFile{{Path: "report.md", Status: "A"}}) {
		t.Fatal(s)
	}
	act("merge", s.Version, "", "")
	if status().CommitsAhead != 0 || gitValue(t, main, "show", "HEAD:report.md") != "second" {
		t.Fatal("merge failed")
	}
	writeReviewFile(t, task, "report.md", "thread edit")
	act("commit", status().Version, "Improve the report", "")
	if got := gitValue(t, task, "log", "-1", "--format=%s"); got != "Improve the report" {
		t.Fatal(got)
	}
	writeReviewFile(t, main, "report.md", "local edit")
	act("merge", status().Version, "", "WORKTREE_MAIN_DIRTY")
	gitValue(t, main, "add", "report.md")
	gitValue(t, main, "commit", "-m", "Edit on Main")
	before := gitValue(t, main, "rev-parse", "HEAD")
	s = status()
	if !slices.Equal(s.Conflicts, []string{"report.md"}) {
		t.Fatal("missing conflict", s)
	}
	act("merge", s.Version, "", "WORKTREE_MERGE_CONFLICT")
	if gitValue(t, main, "rev-parse", "HEAD") != before || gitValue(t, main, "status", "--porcelain") != "" {
		t.Fatal("conflict changed Main")
	}
	writeReviewFile(t, main, "report.md", "second")
	gitValue(t, main, "commit", "-am", "Restore report")
	writeReviewFile(t, main, "main.txt", "keep")
	gitValue(t, main, "add", "main.txt")
	gitValue(t, main, "commit", "-m", "Independent work")
	act("merge", status().Version, "", "")
	if gitValue(t, main, "show", "HEAD:main.txt") != "keep" || gitValue(t, main, "show", "HEAD:report.md") != "thread edit" || len(strings.Fields(gitValue(t, main, "log", "-1", "--format=%P"))) != 2 {
		t.Fatal("divergent merge lost work")
	}
}

func runThreadReview(t *testing.T, project string, repos []shared.ProjectRepository, checkout string, req shared.WorktreeReviewRequest, want int) shared.WorktreeReview {
	t.Helper()
	out := httptest.NewRecorder()
	BrowseProjectMode(project, "project-browse", shared.ProjectBrowseRequest{
		Checkout: checkout, Repositories: repos, Action: "repository", Query: shared.RepositoryQuery{Review: &req},
	}, out)
	if out.Code != want {
		t.Fatalf("%s: got %d, want %d: %s", req.Action, out.Code, want, out.Body)
	}
	if want != 200 {
		return shared.WorktreeReview{}
	}
	var view shared.RepositoryView
	if err := json.Unmarshal(out.Body.Bytes(), &view); err != nil || view.Review == nil {
		t.Fatalf("%s: missing review: %s", req.Action, out.Body)
	}
	return *view.Review
}

func TestDiscardWorktrees(t *testing.T) {
	t.Parallel()
	project := t.TempDir()
	repos := []shared.ProjectRepository{{Name: "web"}, {Name: "notes"}}
	root, err := openProject(t.Context(), project, repos...)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	manager := Manager{project: root, cfg: Config{Repositories: repos}}
	if err := manager.ensureRepositories(t.Context()); err != nil {
		t.Fatal(err)
	}
	webMain := filepath.Join(project, "main", "web")
	writeReviewFile(t, webMain, "report.md", "merged report")
	gitValue(t, webMain, "add", "report.md")
	gitValue(t, webMain, "commit", "-m", "Existing work")
	base := gitValue(t, webMain, "rev-parse", "HEAD")
	tree, err := manager.taskCheckout(t.Context(), "work_finish", true)
	if err != nil {
		t.Fatal(err)
	}
	defer tree.Close()
	web := filepath.Join(tree.Name(), "web")
	writeReviewFile(t, web, "report.md", "unmerged")
	writeReviewFile(t, web, "new.txt", "unmerged")
	gitValue(t, web, "add", "report.md", "new.txt")
	gitValue(t, web, "commit", "-m", "Thread work")
	writeReviewFile(t, web, ".env", "private staging")
	gitValue(t, web, "add", ".env")
	writeReviewFile(t, web, "report.md", "working version")
	writeReviewFile(t, tree.Name(), "top.txt", "top-level task output")
	writeReviewFile(t, filepath.Join(tree.Name(), "notes"), "draft.txt", "untracked")
	writeReviewFile(t, webMain, "main-only.txt", "independent")
	gitValue(t, webMain, "add", "main-only.txt")
	gitValue(t, webMain, "commit", "-m", "Independent main")
	mainHead := gitValue(t, webMain, "rev-parse", "HEAD")
	run := func(action, version string, want int) shared.WorktreeReview {
		t.Helper()
		req := shared.WorktreeReviewRequest{Action: action, Version: version}
		if action == "discard" {
			req.Attempt = "attempt_one"
		}
		return runThreadReview(t, project, repos, "work_finish", req, want)
	}
	preview := run("discard-preview", "", 200)
	var files []string
	for _, f := range preview.Files {
		files = append(files, f.Path)
	}
	slices.Sort(files)
	if !slices.Equal(files, []string{"notes/draft.txt", "top.txt", "web/new.txt", "web/report.md"}) || preview.CommitsAhead != 1 {
		t.Fatal(preview)
	}
	writeReviewFile(t, web, "new.txt", "newer edits")
	run("discard", preview.Version, 409)
	if gitValue(t, web, "rev-parse", "HEAD") == base {
		t.Fatal("stale discard moved the branch")
	}
	preview = run("discard-preview", "", 200)
	run("discard", preview.Version, 200)
	if gitValue(t, web, "rev-parse", "HEAD") != base || gitValue(t, webMain, "rev-parse", "HEAD") != mainHead {
		t.Fatal("wrong branch tips")
	}
	if got, err := os.ReadFile(filepath.Join(web, "report.md")); err != nil || string(got) != "merged report" {
		t.Fatal(string(got), err)
	}
	for _, name := range []string{"web/new.txt", "notes/draft.txt", "top.txt"} {
		if _, err := os.Lstat(filepath.Join(tree.Name(), name)); !os.IsNotExist(err) {
			t.Fatal(name, err)
		}
	}
	if gitValue(t, web, "diff", "--cached", "--name-only") != ".env" {
		t.Fatal("private staging changed")
	}
	if got := run("discard-preview", "", 200); len(got.Files) != 0 || got.CommitsAhead != 0 {
		t.Fatal(got)
	}
	// A file removed by the thread can be replaced by an ignored local file.
	// Restoring the merged version must never silently overwrite that file.
	gitValue(t, web, "rm", "report.md")
	gitValue(t, web, "commit", "--only", "-m", "Remove report", "--", "report.md")
	if err := os.MkdirAll(filepath.Join(webMain, ".git", "info"), 0700); err != nil {
		t.Fatal(err)
	}
	writeReviewFile(t, webMain, ".git/info/exclude", "report.md\n")
	writeReviewFile(t, web, "report.md", "local ignored report")
	run("discard-preview", "", 409)
	if got, err := os.ReadFile(filepath.Join(web, "report.md")); err != nil || string(got) != "local ignored report" {
		t.Fatal(got, err)
	}

}

func TestApproveAllWorktrees(t *testing.T) {
	t.Parallel()
	project, repos, checkout := reviewCheckout(t)
	call := func(action, version, path string, code int) shared.WorktreeReview {
		t.Helper()
		req := shared.WorktreeReviewRequest{Action: action, Version: version, Path: path}
		if action == "approve" || action == "complete-clean" {
			req.Attempt = "attempt_1"
		}
		return runThreadReview(t, project, repos, "work_example", req, code)
	}
	web := reviewGit{ctx: t.Context(), dir: filepath.Join(checkout.Name(), "web")}
	writeReviewFile(t, web.dir, "committed.md", "saved earlier")
	if _, err := web.value("add", "committed.md"); err != nil {
		t.Fatal(err)
	}
	if _, err := web.value("commit", "-m", "Save earlier work"); err != nil {
		t.Fatal(err)
	}
	writeReviewFile(t, checkout.Name(), "summary.md", "text")
	writeReviewFile(t, checkout.Name(), "research/report.md", "text")
	s := call("approval-preview", "", "", 200)
	writeReviewFile(t, checkout.Name(), "web/index.html", "html")
	call("approve", s.Version, "", 409)
	s = call("approval-preview", "", "", 200)
	if len(s.Files) != 4 || s.CommitsAhead != 1 || !s.Uncommitted {
		t.Fatal(s)
	}
	patch := call("approval-preview", s.Version, "research/report.md", 200)
	if !strings.Contains(patch.Patch, "+text") {
		t.Fatal(patch)
	}
	call("complete-clean", s.Version, "", 409)
	main := filepath.Join(project, "main")
	writeReviewFile(t, main, "research/report.md", "conflict")
	git := reviewGit{ctx: t.Context(), dir: filepath.Join(main, "research")}
	if _, err := git.value("add", "report.md"); err != nil {
		t.Fatal(err)
	}
	if _, err := git.value("commit", "-m", "Main edit"); err != nil {
		t.Fatal(err)
	}
	s = call("approval-preview", "", "", 200)
	if !slices.Contains(s.Conflicts, "research/report.md") {
		t.Fatal(s)
	}
	call("approve", s.Version, "", 409)
	if _, err := os.Stat(filepath.Join(main, "web/index.html")); !os.IsNotExist(err) {
		t.Fatal("partial merge on conflict", err)
	}
	writeReviewFile(t, checkout.Name(), "research/report.md", "conflict")
	s = call("approval-preview", "", "", 200)
	call("approve", s.Version, "", 200)
	for _, name := range []string{"summary.md", "web/index.html", "web/committed.md", "research/report.md"} {
		if _, err := os.Stat(filepath.Join(main, name)); err != nil {
			t.Fatal(err)
		}
	}
	s = call("approval-preview", "", "", 200)
	if s.Uncommitted || s.CommitsAhead != 0 || len(s.Files) != 0 {
		t.Fatal(s)
	}
	call("complete-clean", s.Version, "", 200)
	writeReviewFile(t, web.dir, "index.html", "staged only")
	if _, err := web.value("add", "index.html"); err != nil {
		t.Fatal(err)
	}
	writeReviewFile(t, web.dir, "index.html", "html")
	call("approve", s.Version, "", 409)
	if staged, err := web.value("show", ":index.html"); err != nil || staged != "staged only" {
		t.Fatal(staged, err)
	}

}

func TestReviewFileSides(t *testing.T) {
	t.Parallel()
	project, repos, checkout := reviewCheckout(t)
	const path = "web/asset.bin"
	const first = "first\x00\xff"
	const second = "second\x00\x01"
	read := func(req shared.WorktreeReviewRequest, code int) shared.WorktreeReview {
		t.Helper()
		return runThreadReview(t, project, repos, "work_example", req, code)
	}
	preview := shared.WorktreeReviewRequest{Action: "approval-preview"}
	file := func(side, version, expected string) {
		t.Helper()
		r := read(shared.WorktreeReviewRequest{Action: "approval-preview", Version: version, Path: path, FileSide: side}, 200)
		if r.Version != version || r.File == nil || r.File.Path != path || string(r.File.Content) != expected || r.Patch != "" {
			t.Fatal("unexpected preview", r)
		}
	}
	writeReviewFile(t, checkout.Name(), path, first)
	v := read(preview, 200).Version
	file("after", v, first)
	read(shared.WorktreeReviewRequest{Action: "approval-preview", Version: v, Path: path, FileSide: "before"}, 409)
	read(shared.WorktreeReviewRequest{Action: "approval-preview", Version: v, Path: path, FileSide: "other"}, 400)
	read(shared.WorktreeReviewRequest{Action: "approval-preview", Version: v, Path: "web/absent.png", FileSide: "after"}, 409)
	read(shared.WorktreeReviewRequest{Action: "merge-all", Version: v}, 200)
	writeReviewFile(t, checkout.Name(), path, second)
	v = read(preview, 200).Version
	file("before", v, first)
	file("after", v, second)
	if err := checkout.Remove(path); err != nil {
		t.Fatal(err)
	}
	read(shared.WorktreeReviewRequest{Action: "approval-preview", Version: v, Path: path, FileSide: "after"}, 409)
	v = read(preview, 200).Version
	file("before", v, first)
	read(shared.WorktreeReviewRequest{Action: "approval-preview", Version: v, Path: path, FileSide: "after"}, 409)
}

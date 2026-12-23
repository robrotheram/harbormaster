package workspace

import (
	"crypto/sha256"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
)

func TestWorktreeTextEdit(t *testing.T) {
	t.Parallel()
	project, repos, checkout := reviewCheckout(t)
	task := filepath.Join(checkout.Name(), "web")
	main := filepath.Join(project, "main", "web")
	writeReviewFile(t, main, "script", "Main")
	writeReviewFile(t, task, "script", "staged")
	gitValue(t, task, "add", "script")
	writeReviewFile(t, task, "script", "original")
	if err := checkout.Chmod("web/script", 0751); err != nil {
		t.Fatal(err)
	}
	digest := func(s string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(s))) }
	req := shared.WorktreeReviewRequest{
		Action: "edit", Attempt: "attempt_edit", Path: "web/script", Version: digest("original"),
		Message: strings.Repeat("<", shared.WorktreeEditLimit),
	}
	do := func(req shared.WorktreeReviewRequest, problem string) {
		t.Helper()
		res := httptest.NewRecorder()
		BrowseProjectMode(project, "project-browse", shared.ProjectBrowseRequest{
			Checkout: "work_example", Repositories: repos, Action: "repository", Query: shared.RepositoryQuery{Review: &req},
		}, res)
		if res.Code != 409 || !strings.Contains(res.Body.String(), problem) {
			t.Fatalf("%s: want %s, got %d %s", req.Path, problem, res.Code, res.Body)
		}
	}
	runThreadReview(t, project, repos, "main", req, 400)
	res := runThreadReview(t, project, repos, "work_example", req, 200)
	if res.Version != digest(req.Message) {
		t.Fatal("edit did not return the new digest")
	}
	do(req, "WORKTREE_REVIEW_CHANGED")
	if data, err := checkout.ReadFile(req.Path); err != nil || string(data) != req.Message {
		t.Fatal("unexpected task content", err)
	}
	if info, err := checkout.Stat(req.Path); err != nil || info.Mode().Perm() != 0751 {
		t.Fatal("file mode changed", info, err)
	}
	if data, err := os.ReadFile(filepath.Join(main, "script")); err != nil || string(data) != "Main" {
		t.Fatal("changed Main", err)
	}
	if staged := gitValue(t, task, "show", ":script"); staged != "staged" {
		t.Fatal("changed the index", staged)
	}
	req.Version, req.Message = res.Version, ""
	runThreadReview(t, project, repos, "work_example", req, 200)
	if data, err := checkout.ReadFile(req.Path); err != nil || len(data) != 0 {
		t.Fatal("explicit empty replacement failed", err)
	}
	for name, content := range map[string]string{
		"binary": "x\x00y", "invalid": "\xff", "large": strings.Repeat("x", shared.WorktreeEditLimit+1),
	} {
		writeReviewFile(t, task, name, content)
		req.Path, req.Version, req.Message = "web/"+name, digest(content), "text"
		do(req, "WORKTREE_EDIT_UNAVAILABLE")
	}
	writeReviewFile(t, task, "target", "original")
	if err := checkout.Symlink("target", "web/link"); err != nil {
		t.Fatal(err)
	}
	if err := checkout.Symlink("web", "linked"); err != nil {
		t.Fatal(err)
	}
	req.Path, req.Version = "web/missing", digest("original")
	do(req, "WORKTREE_REVIEW_CHANGED")
	for _, path := range []string{"web/link", "linked/target", "research"} {
		req.Path, req.Version = path, digest("original")
		do(req, "WORKTREE_EDIT_UNAVAILABLE")
	}
	if data, err := checkout.ReadFile("web/target"); err != nil || string(data) != "original" {
		t.Fatal("followed a symlink", err)
	}
	for _, path := range []string{"web/.env", "web/.git/config", "work-requests/a", "web/work-requests/secret", "../main/web/target"} {
		req.Path = path
		runThreadReview(t, project, repos, "work_example", req, 400)
	}
}

func TestConcurrentWorktreeTextEdits(t *testing.T) {
	t.Parallel()
	project, repos, checkout := reviewCheckout(t)
	writeReviewFile(t, checkout.Name(), "message.txt", "initial")
	done := make(chan *httptest.ResponseRecorder, 2)
	for _, replacement := range []string{"first", "second"} {
		go func() {
			res := httptest.NewRecorder()
			BrowseProjectMode(project, "project-browse", shared.ProjectBrowseRequest{
				Checkout: "work_example", Repositories: repos, Action: "repository",
				Query: shared.RepositoryQuery{Review: &shared.WorktreeReviewRequest{
					Action: "edit", Attempt: "attempt_edit", Path: "message.txt", Message: replacement,
					Version: fmt.Sprintf("%x", sha256.Sum256([]byte("initial"))),
				}},
			}, res)
			done <- res
		}()
	}
	a, b := <-done, <-done
	if b.Code == 200 {
		a, b = b, a
	}
	if a.Code != 200 || b.Code != 409 || !strings.Contains(b.Body.String(), "WORKTREE_REVIEW_CHANGED") {
		t.Fatalf("wanted one save and one stale edit, got %d %s and %d %s", a.Code, a.Body, b.Code, b.Body)
	}
}

func TestWorktreeCreateDelete(t *testing.T) {
	t.Parallel()
	project, repos, checkout := reviewCheckout(t)
	digest := func(s string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(s))) }
	req := shared.WorktreeReviewRequest{Action: "create", Attempt: "attempt_example", Path: "web/src/ui/empty.txt"}
	do := func(mode string, want int, code string) {
		t.Helper()
		res := httptest.NewRecorder()
		BrowseProjectMode(project, mode, shared.ProjectBrowseRequest{
			Checkout: "work_example", Repositories: repos, Action: "repository", Query: shared.RepositoryQuery{Review: &req},
		}, res)
		if res.Code != want || !strings.Contains(res.Body.String(), code) {
			t.Fatalf("%s %s: want %d %q, got %d %s", req.Action, req.Path, want, code, res.Code, res.Body)
		}
	}
	const changed = "WORKTREE_REVIEW_CHANGED"
	const unavailable = "WORKTREE_EDIT_UNAVAILABLE"
	runThreadReview(t, project, repos, "main", req, 400)
	do("project-browse-read", 400, "INVALID_REQUEST")
	do("project-browse", 200, digest(""))
	req.Message = "do not overwrite"
	do("project-browse", 409, changed)
	if data, err := checkout.ReadFile(req.Path); err != nil || len(data) != 0 {
		t.Fatal("duplicate create replaced file", err)
	}
	req.Action, req.Message, req.Version = "delete", "", digest("stale")
	do("project-browse", 409, changed)
	req.Version = digest("")
	do("project-browse-read", 400, "INVALID_REQUEST")
	do("project-browse", 200, req.Version)
	do("project-browse", 409, changed)
	if _, err := checkout.Lstat(req.Path); !os.IsNotExist(err) {
		t.Fatal("deleted file still present", err)
	}
	req.Path = "web/src/ui"
	do("project-browse", 409, unavailable)
	req.Path = "web/missing/file.txt"
	do("project-browse", 409, changed)
	if _, err := os.Stat(filepath.Join(project, "main", "web", "src")); !os.IsNotExist(err) {
		t.Fatal("modified Main", err)
	}

	binary := strings.Repeat("\x00\xff", shared.WorktreeEditLimit)
	req.Path, req.Version = "asset.bin", digest(binary)
	writeReviewFile(t, checkout.Name(), req.Path, binary)
	do("project-browse", 200, req.Version)
	if _, err := checkout.Lstat(req.Path); !os.IsNotExist(err) {
		t.Fatal("binary was not deleted", err)
	}
	writeReviewFile(t, checkout.Name(), req.Path, "x")
	if err := os.Truncate(filepath.Join(checkout.Name(), req.Path), shared.FileReviewLimit+1); err != nil {
		t.Fatal(err)
	}
	do("project-browse", 409, unavailable)
}

func TestWorktreeCreateDeleteBoundaries(t *testing.T) {
	t.Parallel()
	project, repos, checkout := reviewCheckout(t)
	if err := checkout.Symlink("src", "web/link"); err != nil {
		t.Fatal(err)
	}
	if err := checkout.Symlink("research", "shortcut"); err != nil {
		t.Fatal(err)
	}
	writeReviewFile(t, checkout.Name(), "research/target", "original")
	for _, action := range []string{"create", "delete"} {
		req := shared.WorktreeReviewRequest{Action: action, Attempt: "attempt_example"}
		if action == "delete" {
			req.Version = fmt.Sprintf("%x", sha256.Sum256([]byte("original")))
		}
		for _, path := range []string{"web/link", "shortcut/target", "shortcut/new/file", "web/link/new", "research"} {
			req.Path = path
			runThreadReview(t, project, repos, "work_example", req, 409)
		}
		req.Path = "web/new/file"
		runThreadReview(t, project, repos, "work_absent", req, 409)
	}
	if data, err := checkout.ReadFile("research/target"); err != nil || string(data) != "original" {
		t.Fatal("followed symlink", err)
	}
	if info, err := checkout.Lstat("web/link"); err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Fatal("replaced symlink", err)
	}
	if _, err := checkout.Lstat("research/new"); !os.IsNotExist(err) {
		t.Fatal("created directory through symlink", err)
	}
	if _, err := os.Stat(filepath.Join(project, "worktrees", "work_absent")); !os.IsNotExist(err) {
		t.Fatal("created missing checkout", err)
	}
}

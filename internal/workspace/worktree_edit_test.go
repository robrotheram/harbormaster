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
	for _, path := range []string{"web/link", "linked/target", "web/missing", "research"} {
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

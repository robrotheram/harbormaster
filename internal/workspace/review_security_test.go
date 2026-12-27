package workspace

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"agent-workbench/internal/shared"
)

func TestSecurityScanRequiresIsolatedReaderAndCurrentReview(t *testing.T) {
	t.Parallel()
	project, repos, checkout := reviewCheckout(t)
	task := filepath.Join(checkout.Name(), "web")
	writeReviewFile(t, task, "app.go", "package one\n")
	preview := runThreadReview(t, project, repos, "work_example", shared.WorktreeReviewRequest{Action: "approval-preview"}, 200)
	if len(preview.Files) != 1 || preview.Files[0].Repo != "web" || preview.Files[0].Path != "web/app.go" {
		t.Fatal(preview.Files)
	}
	req := shared.WorktreeReviewRequest{Action: "security-scan", Version: preview.Version}
	in := shared.ProjectBrowseRequest{Checkout: "work_example", Action: "repository", Repositories: repos, Query: shared.RepositoryQuery{Review: &req}}
	if !in.Valid() || !in.ReadOnly() || !req.ThreadMerge() {
		t.Fatal("security scan must be a read-only thread comparison")
	}
	runThreadReview(t, project, repos, "work_example", req, 503)
	head := gitValue(t, task, "rev-parse", "HEAD")
	run := func(want int) *shared.WorktreeReview {
		t.Helper()
		out := httptest.NewRecorder()
		BrowseProjectMode(project, "project-browse-read", in, out)
		if out.Code != want {
			t.Fatal(out.Code, out.Body)
		}
		var view shared.RepositoryView
		if err := json.Unmarshal(out.Body.Bytes(), &view); err != nil {
			t.Fatal(err)
		}
		return view.Review
	}
	result := run(200)
	if result == nil || result.Version != preview.Version || result.Security == nil || result.Security.Status == "" || len(result.Files) != 0 {
		t.Fatal(result)
	}
	writeReviewFile(t, task, "app.go", "package two\n")
	run(409)
	if gitValue(t, task, "rev-parse", "HEAD") != head || gitValue(t, task, "status", "--porcelain") != "?? app.go" {
		t.Fatal("security scan changed the checkout")
	}
}

func testTrivy(t *testing.T, script string, database bool) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "trivy"), []byte("#!/bin/sh\nset -eu\n"+script), 0700); err != nil {
		t.Fatal(err)
	}
	if database {
		db := filepath.Join(dir, "cache", "db")
		if err := os.MkdirAll(db, 0700); err != nil {
			t.Fatal(err)
		}
		writeReviewFile(t, db, "trivy.db", "fixture")
		writeReviewFile(t, db, "metadata.json", fmt.Sprintf(`{"Version":2,"UpdatedAt":%q}`, time.Now().UTC().Format(time.RFC3339)))
	}
	return dir
}

func TestSecurityScanFreezesUncommittedBlobsOutsideCheckout(t *testing.T) {
	t.Setenv("WORKSPACE_TOKEN", "do-not-pass")
	t.Setenv("TRIVY_CONFIG", "do-not-pass")
	_, _, checkout := reviewCheckout(t)
	task := filepath.Join(checkout.Name(), "web")
	g := reviewGit{ctx: t.Context(), dir: task}
	writeReviewFile(t, task, "app.go", "package first\n")
	writeReviewFile(t, task, ".gitattributes", "app.go export-ignore\n")
	gitValue(t, task, "add", "app.go", ".gitattributes")
	gitValue(t, task, "commit", "-m", "Initial")
	base := gitValue(t, task, "rev-parse", "HEAD")
	writeReviewFile(t, task, "app.go", "package revised\n")
	writeReviewFile(t, task, "new.go", "package added\n")
	writeReviewFile(t, task, ".env", "do-not-read")
	tree, err := g.snapshot(filepath.Join(t.TempDir(), "index"), base)
	if err != nil {
		t.Fatal(err)
	}
	tools := testTrivy(t, `
[ -z "${WORKSPACE_TOKEN-}" ] && [ -z "${TRIVY_CONFIG-}" ] || exit 1
[ "$PATH" = /nonexistent ] && [ "$HOME" = "$PWD" ] && [ "$1" = fs ] || exit 1
case "$*" in
  *'--scanners vuln,misconfig,secret'*'--offline-scan'*'--skip-db-update'*'--skip-check-update'*'--config= --ignorefile= --secret-config '*) ;;
  *) exit 2 ;;
esac
for path do :; done
[ "$path" != "$PWD" ] && [ ! -e "$path/.env" ] && [ ! -e "$path/.git" ] || exit 3
read -r version < "$path/app.go"
case "$version" in
  "package first") [ ! -e "$path/new.go" ] ;;
  "package revised") [ -e "$path/new.go" ] ;;
  *) exit 4 ;;
esac
printf 'fixture\tDEBUG\t[secret] Using streaming scanner\tfile_path="app.go"\n' >&2
printf 'fixture\tERROR\t[misconfig] Falling back to embedded checks\n' >&2
printf '%s' '{"SchemaVersion":2,"ArtifactType":"filesystem","Trivy":{"Version":"0.76.2"}}'
`, true)
	s := newSecurityReview(t.Context(), tools)
	defer s.close()
	s.add("web", "web", g, base, tree, []shared.WorktreeReviewFile{{Path: "web/app.go", Status: "M"}, {Path: "web/new.go", Status: "A"}})
	s.capture()
	writeReviewFile(t, task, "app.go", "package later\n")
	if s.repos[0].after == nil {
		t.Fatal(s.result)
	}
	for _, name := range []string{"", "app.go", "new.go"} {
		info, err := os.Stat(filepath.Join(s.repos[0].after.dir, name))
		if err != nil || info.Mode().Perm()&0222 != 0 {
			t.Fatal("snapshot should be read-only", name, err)
		}
	}
	res := s.run(t.Context())
	if res.Status != "complete" || res.Base == "" || res.Scanner == "" || !slices.Equal(res.Verified, []string{"web/app.go"}) {
		t.Fatal(res)
	}
	s.close()
	if _, err := os.Stat(s.dir); !os.IsNotExist(err) {
		t.Fatal("snapshot not removed", err)
	}
}

func TestSecurityScanRejectsLinksAndPrivatePaths(t *testing.T) {
	t.Parallel()
	_, _, checkout := reviewCheckout(t)
	task := filepath.Join(checkout.Name(), "web")
	writeReviewFile(t, task, ".env", "private")
	writeReviewFile(t, task, "app.go", "package app\n")
	if err := os.Symlink("/outside", filepath.Join(task, "other")); err != nil {
		t.Fatal(err)
	}
	gitValue(t, task, "add", "-f", ".env", "app.go", "other")
	gitValue(t, task, "commit", "-m", "Initial")
	tools := testTrivy(t, `printf '%s' '{"SchemaVersion":2,"ArtifactType":"filesystem","Trivy":{"Version":"0.76.2"}}'`, false)
	s := newSecurityReview(t.Context(), tools)
	defer s.close()
	g := reviewGit{ctx: t.Context(), dir: task}
	s.add("web", "web", g, "HEAD", "HEAD", nil)
	s.capture()
	snap := s.repos[0].after
	if snap == nil || len(snap.files) != 1 || !snap.files["app.go"] || !snap.skipped["web/other"] || !snap.skipped["web/.env"] {
		t.Fatal(snap)
	}
	entries, err := os.ReadDir(snap.dir)
	if err != nil || len(entries) != 1 || entries[0].Name() != "app.go" {
		t.Fatal(entries, err)
	}
	if got := s.run(t.Context()); got.Status != "partial" || len(got.Skipped) != 2 || len(got.Verified) != 0 {
		t.Fatal(got)
	}
	if s.freeze(&s.repos[0], "HEAD", "proposed", &scanBudget{bytes: 1, files: 5}) != nil {
		t.Fatal("oversized snapshot accepted")
	}
}

func TestSecurityScanFailureDoesNotPublishRawDiagnostics(t *testing.T) {
	t.Parallel()
	for _, script := range []string{"", "echo private-content >&2; exit 1", "echo private-content", `echo '{"SchemaVersion":2,"ArtifactType":"filesystem","Trivy":{"Version":"wrong"}}'`, "exit 0"} {
		t.Run(fmt.Sprintf("%d", len(script)), func(t *testing.T) {
			tools := t.TempDir()
			if script != "" {
				tools = testTrivy(t, script, true)
			}
			s := newSecurityReview(t.Context(), tools)
			defer s.close()
			s.repos = []securityRepository{{after: &scanTree{dir: t.TempDir()}}}
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			if script == "exit 0" {
				cancel()
			}
			got := s.run(ctx)
			data, err := json.Marshal(got)
			if err != nil || got.Status != "unavailable" || len(got.Skipped) == 0 || strings.Contains(string(data), "private-content") {
				t.Fatal(string(data), err)
			}
		})
	}
}

func TestSecuritySkippedPathsDoNotHideUnrelatedWarnings(t *testing.T) {
	t.Parallel()
	_, _, checkout := reviewCheckout(t)
	task := filepath.Join(checkout.Name(), "web")
	link := filepath.Join(task, "previous-link")
	if err := os.Symlink("/outside", link); err != nil {
		t.Fatal(err)
	}
	writeReviewFile(t, task, ".env", "private")
	gitValue(t, task, "add", "-f", ".env", "previous-link")
	gitValue(t, task, "commit", "-m", "Initial")
	if err := os.Remove(link); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"previous-link", "app.go", "requirements.txt"} {
		writeReviewFile(t, task, path, "new content\n")
	}
	g := reviewGit{ctx: t.Context(), dir: task}
	tree, err := g.snapshot(filepath.Join(t.TempDir(), "index"), "HEAD")
	if err != nil {
		t.Fatal(err)
	}
	tools := testTrivy(t, `
for path do :; done
if [ -e "$path/app.go" ]; then
    printf '%s' '{"SchemaVersion":2,"ArtifactType":"filesystem","Trivy":{"Version":"0.76.2"},"Results":[
        {"Target":"previous-link","Secrets":[{"RuleID":"key","Severity":"HIGH"}]},
        {"Target":"app.go","Secrets":[{"RuleID":"key","Severity":"HIGH"}]},
        {"Target":"requirements.txt","Vulnerabilities":[{"VulnerabilityID":"CVE-2020-1000","PkgName":"example","Severity":"CRITICAL"}]}
    ]}'
else
    printf '%s' '{"SchemaVersion":2,"ArtifactType":"filesystem","Trivy":{"Version":"0.76.2"}}'
fi
`, true)
	s := newSecurityReview(t.Context(), tools)
	defer s.close()
	s.add("web", "web", g, "HEAD", tree, []shared.WorktreeReviewFile{{Path: "web/app.go", Status: "A"}})
	s.capture()
	report := s.run(t.Context())
	if report.Status != "partial" || len(report.Findings) != 3 || len(report.Verified) > 0 {
		t.Fatal(report)
	}
	for _, f := range report.Findings {
		if f.Path == "web/previous-link" && f.Change != "Unknown" || f.Path != "web/previous-link" && f.Change != "New" {
			t.Fatal(f)
		}
	}
}

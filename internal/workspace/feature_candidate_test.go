package workspace

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
)

func TestCombinedFeatureCandidate(t *testing.T) {
	t.Parallel()
	project, repos, one := reviewCheckout(t)
	root, err := os.OpenRoot(project)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	manager := Manager{project: root, cfg: Config{Repositories: repos}}
	two, err := manager.taskCheckout(t.Context(), "work_second", true)
	if err != nil {
		t.Fatal(err)
	}
	defer two.Close()
	writeReviewFile(t, one.Name(), "web/first.txt", "first")
	writeReviewFile(t, two.Name(), "web/second.txt", "second")
	writeReviewFile(t, two.Name(), "research/.env", "secret")
	writeReviewFile(t, two.Name(), "research/third.txt", "third")
	writeReviewFile(t, one.Name(), "plan.md", "expected")
	for path, name := range map[string]string{
		filepath.Join(one.Name(), "web"):      "first.txt",
		filepath.Join(two.Name(), "web"):      "second.txt",
		filepath.Join(two.Name(), "research"): "third.txt",
	} {
		gitValue(t, path, "add", "--", name)
		gitValue(t, path, "commit", "-m", "Task changes")
	}
	gitValue(t, filepath.Join(project, "main", "research"), "branch", "release/2.4")
	targets := map[string]string{"research": "release/2.4"}
	query := &shared.FeatureCandidateQuery{WorkIDs: []string{"work_example", "work_second"}, Source: true, Evidence: true, Targets: targets}
	input := shared.ProjectBrowseRequest{Checkout: "main", Action: "repository", Repositories: repos, Query: shared.RepositoryQuery{Candidate: query}}
	read := func(want int) shared.FeatureCandidate {
		t.Helper()
		w := httptest.NewRecorder()
		BrowseProjectMode(project, "project-browse-read", input, w)
		if w.Code != want {
			t.Fatal(w.Code, w.Body.String())
		}
		if want == 409 && !strings.Contains(w.Body.String(), `"conflicts":["web/first.txt"]`) {
			t.Fatal("missing service-relative conflict path", w.Body.String())
		}
		var out shared.FeatureCandidate
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	a := read(200)
	if len(a.Repositories) != 3 || len(a.Versions) != 2 {
		t.Fatal(a.Repositories, a.Versions)
	}
	for _, repo := range a.Repositories {
		branch, head := gitValue(t, filepath.Join(project, "main", repo.Name), "branch", "--show-current"), ""
		if repo.Name == "research" {
			branch = targets[repo.Name]
			head = gitValue(t, filepath.Join(two.Name(), "research"), "rev-parse", "HEAD")
		}
		if repo.Branch != branch || repo.SourceHead != head {
			t.Fatalf("expected branch %q and unique committed source %q for %+v", branch, head, repo)
		}
	}
	if a.Evidence == nil || a.Evidence.Truncated || len(a.Evidence.Files) != 4 {
		t.Fatalf("expected four reviewable paths, got %+v", a.Evidence)
	}
	for id, version := range a.Versions {
		review := runThreadReview(t, project, repos, id, shared.WorktreeReviewRequest{Action: "approval-preview", Targets: targets}, 200)
		if review.Version != version {
			t.Fatalf("version mismatch for %s", id)
		}
		for _, file := range review.Files {
			dir, _, nested := strings.Cut(file.Path, "/")
			if !nested {
				dir = ""
			}
			if file.Repo != dir {
				t.Fatalf("wrong approval repository for %s: %q", file.Path, file.Repo)
			}
			// The candidate carries the repository on FeatureFile and
			// omits optional approval-only change statistics.
			file.Repo, file.Added, file.Deleted = "", nil, nil
			if !slices.Contains(a.Evidence.Files, shared.FeatureFile{WorkID: id, Repository: dir, WorktreeReviewFile: file}) {
				t.Fatalf("missing exact approval evidence for %s %v", id, file)
			}
		}
	}
	z, err := zip.NewReader(bytes.NewReader(a.Source), int64(len(a.Source)))
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range z.File {
		if strings.Contains(file.Name, ".env") || strings.Contains(file.Name, ".git/") {
			t.Fatal("private path in bundle", file.Name)
		}
	}
	for name, content := range map[string]string{"web/first.txt": "first", "web/second.txt": "second", "research/third.txt": "third", "plan.md": "expected"} {
		file, err := z.Open(name)
		if err != nil {
			t.Fatal(name, err)
		}
		got, err := io.ReadAll(file)
		file.Close()
		if err != nil || string(got) != content {
			t.Fatal(name, string(got), err)
		}
		if _, err := os.Stat(filepath.Join(project, "main", name)); !os.IsNotExist(err) {
			t.Fatal("changed Main", name)
		}
	}
	query.Evidence = false
	if b := read(200); b.Evidence != nil || !bytes.Equal(b.Source, a.Source) {
		t.Fatal("export was not reproducible")
	}
	writeReviewFile(t, two.Name(), "web/first.txt", "conflict")
	read(409)
}

func TestFeatureEvidenceTruncation(t *testing.T) {
	t.Parallel()
	project, repos, checkout := reviewCheckout(t)
	for i := range 500 {
		writeReviewFile(t, checkout.Name(), fmt.Sprintf("web/review-%03d.txt", i), "private patch contents")
	}
	q := &shared.FeatureCandidateQuery{WorkIDs: []string{"work_example"}, Evidence: true}
	input := shared.ProjectBrowseRequest{Checkout: "main", Action: "repository", Repositories: repos, Query: shared.RepositoryQuery{Candidate: q}}
	w := httptest.NewRecorder()
	BrowseProjectMode(project, "project-browse-read", input, w)
	var result shared.FeatureCandidate
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || result.Evidence == nil {
		t.Fatalf("missing evidence: %d", w.Code)
	}
	data, err := json.Marshal(result.Evidence.Files)
	if err != nil || len(data) > shared.FeatureEvidenceLimit || !result.Evidence.Truncated || len(result.Evidence.Files) == 0 {
		t.Fatal("expected bounded partial evidence", len(data), err)
	}
	if len(result.Source) != 0 || strings.Contains(w.Body.String(), "private patch contents") {
		t.Fatal("review metadata contained file content")
	}
}

func TestFeatureLandedQuery(t *testing.T) {
	t.Parallel()
	sha := strings.Repeat("a", 40)
	q := shared.FeatureCandidateQuery{WorkIDs: []string{"work_example"}, Landed: map[string]string{"": sha}}
	for i := range 16 {
		q.Landed[fmt.Sprintf("service%d", i)] = strings.Repeat("b", 64)
	}
	if !q.Valid() {
		t.Fatal("valid full commit IDs and project root rejected")
	}
	q.Landed["extra"] = sha
	if q.Valid() {
		t.Fatal("oversized landing set allowed")
	}
	for _, bad := range []map[string]string{
		{"../web": sha}, {"work-requests": sha}, {"web": "main"}, {"web": sha[:12]},
		{"web": sha + "^{tree}"}, {"web": strings.Repeat("x", 40)}, {"web": ""},
	} {
		q.Landed = bad
		if q.Valid() {
			t.Fatalf("accepted invalid commit reference %+v", bad)
		}
	}
}

func TestFeatureLandedRequiresExactLocalCommitTree(t *testing.T) {
	t.Parallel()
	project, repos, checkout := reviewCheckout(t)
	root, web := checkout.Name(), filepath.Join(checkout.Name(), "web")
	for _, dir := range []string{root, web} {
		writeReviewFile(t, dir, "review.txt", "fix")
		gitValue(t, dir, "add", "--", "review.txt")
		gitValue(t, dir, "commit", "-m", "Task change")
	}
	rootCommit := gitValue(t, root, "rev-parse", "HEAD")
	// A provider squash may have the same tree as the tested proposal and
	// a different commit ID. No local branch needs to move to verify it.
	provider := gitValue(t, web, "commit-tree", "HEAD^{tree}", "-p", "HEAD^", "-m", "Squashed by provider")
	main := filepath.Join(project, "main", "web")
	before := gitValue(t, main, "rev-parse", "HEAD")
	query := &shared.FeatureCandidateQuery{WorkIDs: []string{"work_example"}}
	input := shared.ProjectBrowseRequest{Checkout: "main", Action: "repository", Repositories: repos, Query: shared.RepositoryQuery{Candidate: query}}
	check := func(request, want map[string]string) {
		t.Helper()
		query.Landed = request
		out := httptest.NewRecorder()
		BrowseProjectMode(project, "project-browse-read", input, out)
		var got shared.FeatureCandidate
		if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &got) != nil || !maps.Equal(got.Landed, want) {
			t.Fatalf("expected %+v, got %d %s", want, out.Code, out.Body)
		}
	}
	check(map[string]string{"": rootCommit, "web": provider, "research": strings.Repeat("1", 40)}, map[string]string{"": rootCommit, "web": provider})
	check(map[string]string{"": gitValue(t, root, "rev-parse", "HEAD^"), "web": gitValue(t, web, "rev-parse", "HEAD^{tree}")}, nil)
	gitValue(t, web, "tag", "-a", "merged", "-m", "Release", provider)
	check(map[string]string{"web": gitValue(t, web, "rev-parse", "refs/tags/merged")}, nil)
	writeReviewFile(t, web, "review.txt", "uncommitted changes")
	check(map[string]string{"web": provider}, nil)
	if gitValue(t, main, "rev-parse", "HEAD") != before {
		t.Fatal("verification moved the destination")
	}
}

func TestFourWorktreesAcrossFourServices(t *testing.T) {
	t.Parallel()
	project := t.TempDir()
	repos := []shared.ProjectRepository{{Name: "Orders"}, {Name: "Billing"}, {Name: "Stock"}, {Name: "Mail"}}
	root, err := openProject(t.Context(), project, repos...)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	m := Manager{project: root, cfg: Config{Repositories: repos}}
	ids := []string{"work_cancel", "work_bill", "work_stock", "work_email"}
	for i, id := range ids {
		task, err := m.taskCheckout(t.Context(), id, true)
		if err != nil {
			t.Fatal(err)
		}
		writeReviewFile(t, task.Name(), "Orders/"+id+".txt", id)
		if i != 0 {
			writeReviewFile(t, task.Name(), repos[i].Name+"/change.txt", id)
		}
		task.Close()
	}
	read := func(active []string) shared.FeatureCandidate {
		t.Helper()
		in := shared.ProjectBrowseRequest{Checkout: "main", Repositories: repos, Action: "repository", Query: shared.RepositoryQuery{Candidate: &shared.FeatureCandidateQuery{WorkIDs: active, Source: true}}}
		out := httptest.NewRecorder()
		BrowseProjectMode(project, "project-browse-read", in, out)
		var result shared.FeatureCandidate
		if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &result) != nil {
			t.Fatalf("candidate: %d %s", out.Code, out.Body)
		}
		return result
	}
	initial := read(ids)
	if len(initial.Inputs) != 4 || len(initial.Repositories) != 5 {
		t.Fatal("missing a task, service or root checkout")
	}
	for i, id := range ids {
		current := initial
		if i > 0 {
			current = read(ids[i:])
		}
		if !bytes.Equal(initial.Source, current.Source) || current.Inputs[id] != initial.Inputs[id] {
			t.Fatal("integrating a sibling changed the test source or remaining task")
		}
		if i > 0 && current.Versions[id] == initial.Versions[id] {
			t.Fatal("review did not account for new Main")
		}
		result := runThreadReview(t, project, repos, id, shared.WorktreeReviewRequest{Action: "approve", Attempt: "attempt_" + id, Version: current.Versions[id]}, 200)
		for _, row := range result.Repositories {
			if row.Pending || row.Name == "Orders" && (row.IntegratedHead == "" || row.ExpectedHead != row.Target) {
				t.Fatal("missing receipt", row)
			}
		}
	}
	for _, repo := range initial.Repositories {
		dir := filepath.Join(project, "main", repo.Name)
		if got := gitValue(t, dir, "rev-parse", "HEAD^{tree}"); got != repo.Tree {
			t.Fatalf("%s landed %s, tested %s", repo.Name, got, repo.Tree)
		}
	}
}

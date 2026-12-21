package workspace

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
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
	input := shared.ProjectBrowseRequest{Checkout: "main", Action: "repository", Repositories: repos, Query: shared.RepositoryQuery{Candidate: &shared.FeatureCandidateQuery{WorkIDs: []string{"work_example", "work_second"}, Source: true}}}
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
	for id, version := range a.Versions {
		review := runThreadReview(t, project, repos, id, shared.WorktreeReviewRequest{Action: "approval-preview"}, 200)
		if review.Version != version {
			t.Fatalf("version mismatch for %s", id)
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
	if b := read(200); !bytes.Equal(b.Source, a.Source) {
		t.Fatal("export was not reproducible")
	}
	writeReviewFile(t, two.Name(), "web/first.txt", "conflict")
	read(409)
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

package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"agent-workbench/internal/projectfiles"
	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/store"
)

type projectFilesNoRuntime struct{ protocol.Runtime }

type testProjectBlobs map[string][]byte

func (b testProjectBlobs) Put(_ context.Context, key string, content []byte) error {
	b[key] = bytes.Clone(content)
	return nil
}

func (b testProjectBlobs) Get(_ context.Context, key string) ([]byte, error) {
	return b[key], nil
}

func (b testProjectBlobs) Delete(_ context.Context, key string) error {
	delete(b, key)
	return nil
}

func TestProjectFilesAfterWorkerStop(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	blobs := testProjectBlobs{}
	s.cfg.ProjectFiles = blobs
	s.cfg.ProjectTokens = map[string]string{"project-token": "default"}

	worker := create(t, s, "project-file-source")
	if _, err := rt.StartConfigured(t.Context(), worker.ID, protocol.WorkspaceSpec{}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(rt.base, worker.ID, "files/report.txt"), []byte("restricted result"), 0600); err != nil {
		t.Fatal(err)
	}
	const endpoint = "/v1/projects/default/files"
	input, _ := json.Marshal(map[string]string{"path": "reports/report.txt", "worker_id": worker.ID, "source_path": "report.txt", "idempotency_key": "import-report"})
	result := request(t, s, "POST", endpoint, string(input))
	if result.Code != 201 {
		t.Fatalf("import: %d %s", result.Code, result.Body)
	}
	var version store.ProjectFile
	if err := json.Unmarshal(result.Body.Bytes(), &version); err != nil || version.Version == "" {
		t.Fatalf("invalid saved version: %s", result.Body)
	}
	if err := rt.Stop(t.Context(), worker.ID); err != nil {
		t.Fatal(err)
	}
	// A runtime that panics on calls will fail the test if a file read or accepted retry uses it.
	s.Runtime = projectFilesNoRuntime{}
	for _, path := range []string{endpoint, endpoint + "?folder=reports"} {
		if w := request(t, s, "GET", path, ""); w.Code != 200 || !strings.Contains(w.Body.String(), "reports") {
			t.Fatalf("list: %d %s", w.Code, w.Body)
		}
	}
	path := "/v1/projects/default/file-versions/" + version.Version + "/content"
	if w := request(t, s, "GET", path, ""); w.Code != 200 || w.Body.String() != "restricted result" || !strings.HasPrefix(w.Header().Get("Content-Disposition"), "attachment") {
		t.Fatalf("offline read: %d %s", w.Code, w.Body)
	}
	if w := request(t, s, "POST", endpoint, string(input)); w.Code != 200 {
		t.Fatalf("accepted retry: %d %s", w.Code, w.Body)
	}
	for _, url := range []string{path, endpoint, endpoint + "?view=tree"} {
		req := httptest.NewRequest("GET", url, nil)
		req.Header.Set("Authorization", "Bearer project-token")
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, req)
		if w.Code != 404 {
			t.Fatalf("project token accessed restricted storage: %d %s", w.Code, w.Body)
		}
	}
	blobs["default/"+version.Version] = []byte("corrupt")
	if w := request(t, s, "GET", path, ""); w.Code != 503 || strings.Contains(w.Body.String(), "corrupt") {
		t.Fatalf("integrity check: %d %s", w.Code, w.Body)
	}
}

func TestProjectFilesCreateAndReplace(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	s.Runtime = projectFilesNoRuntime{}
	blobs := testProjectBlobs{}
	s.cfg.ProjectFiles = blobs
	const endpoint = "/v1/projects/default/files"
	save := func(path, key, base string, status int) store.ProjectFile {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"path": path, "content": "aGVsbG8=", "idempotency_key": key, "base_version": base})
		w := request(t, s, "POST", endpoint, string(body))
		if w.Code != status {
			t.Fatalf("save: %d %s", w.Code, w.Body)
		}
		var result store.ProjectFile
		_ = json.Unmarshal(w.Body.Bytes(), &result)
		return result
	}
	first := save("reports/a.txt", "key-one", "", 201)
	save("reports/a.txt", "key-two", "", 409)
	save("reports/a.txt/child", "key-three", "", 409)
	save("reports", "key-four", "", 409)
	second := save("reports/a.txt", "key-five", first.Version, 201)
	if second.Version == first.Version {
		t.Fatal("version ID reused")
	}
	save("reports/a.txt", "key-six", first.Version, 409)
	if len(blobs) != 2 {
		t.Fatalf("rejected publications left objects: %d", len(blobs))
	}
	if w := request(t, s, "GET", "/v1/projects/default/file-versions/"+first.Version+"/content", ""); w.Code != 200 || w.Body.String() != "hello" {
		t.Fatalf("historical read: %d %s", w.Code, w.Body)
	}
	save("summaries/b.txt", "key-seven", "", 201)
	w := request(t, s, "GET", endpoint+"?view=tree", "")
	var tree struct{ Items []store.ProjectFile }
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &tree) != nil || len(tree.Items) != 2 || tree.Items[0].Version != second.Version || tree.Items[1].Path != "summaries/b.txt" {
		t.Fatalf("current file tree: %d %s", w.Code, w.Body)
	}
	w = request(t, s, "GET", endpoint+"?view=tree&after=reports%2Fa.txt", "")
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &tree) != nil || len(tree.Items) != 1 || tree.Items[0].Path != "summaries/b.txt" {
		t.Fatalf("tree cursor: %d %s", w.Code, w.Body)
	}
	remove := func(version string, want int) {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"path": first.Path, "base_version": version})
		w := request(t, s, "POST", endpoint+"/delete", string(body))
		if w.Code != want {
			t.Fatalf("delete %s: %d %s", version, w.Code, w.Body)
		}
	}
	remove("", 400)
	remove(first.Version, 409)
	remove(second.Version, 200)
	remove(second.Version, 409)
	w = request(t, s, "GET", endpoint+"?view=tree", "")
	if json.Unmarshal(w.Body.Bytes(), &tree) != nil || len(tree.Items) != 1 || tree.Items[0].Path != "summaries/b.txt" {
		t.Fatalf("tree after delete: %s", w.Body)
	}
	if w := request(t, s, "GET", "/v1/projects/default/file-versions/"+second.Version+"/content", ""); w.Code != 200 || w.Body.String() != "hello" {
		t.Fatalf("deleted page's immutable version: %d %s", w.Code, w.Body)
	}
	save(first.Path, "recreate-page", "", 201)
	remove(second.Version, 409)
}

func TestRustFSProjectFileRoundTrip(t *testing.T) {
	t.Parallel()
	endpoint := os.Getenv("TEST_RUSTFS_ENDPOINT")
	if endpoint == "" {
		t.Skip("TEST_RUSTFS_ENDPOINT is unset")
	}
	s, _ := setup(t)
	s.Runtime = projectFilesNoRuntime{}
	if dsn := os.Getenv("TEST_RUSTFS_DATABASE_URL"); dsn != "" {
		db, err := store.Open(t.Context(), dsn)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { db.DB.Close() })
		s = New(db, projectFilesNoRuntime{}, s.cfg)
	}
	backend, err := projectfiles.NewRustFS(endpoint, "harbormaster-project-files", os.Getenv("TEST_RUSTFS_ACCESS_KEY"), os.Getenv("TEST_RUSTFS_SECRET_KEY"))
	if err != nil {
		t.Fatal(err)
	}
	if err := backend.EnsureBucket(t.Context()); err != nil {
		t.Fatal(err)
	}
	s.cfg.ProjectFiles = backend
	w := request(t, s, "POST", "/v1/projects/default/files", `{"path":"hello.txt","content":"aGVsbG8=","idempotency_key":"rustfs-round-trip"}`)
	if w.Code != 201 {
		t.Fatalf("RustFS save: %d %s", w.Code, w.Body)
	}
	var saved store.ProjectFile
	if err := json.Unmarshal(w.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	w = request(t, s, "GET", "/v1/projects/default/file-versions/"+saved.Version+"/content", "")
	if w.Code != 200 || w.Body.String() != "hello" {
		t.Fatalf("RustFS read: %d %s", w.Code, w.Body)
	}
}

func TestProjectFilesRequireCurrentHumanMembership(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	s.Runtime = projectFilesNoRuntime{}
	s.cfg.ProjectFiles = testProjectBlobs{}
	project := domainProject(t, s, "private-files")
	foreign := domainProject(t, s, "other-files")
	root := "/v1/projects/" + project.ID
	invite := request(t, s, "POST", root+"/members", `{"email":"reader@example.com","role":"member","revision":0,"action":"invite"}`)
	if invite.Code != 200 {
		t.Fatal(invite.Code, invite.Body)
	}
	if w := humanRequest(t, s, "reader@example.com", "POST", root+"/accept-invitation", `{"revision":1}`); w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
	w := humanRequest(t, s, "reader@example.com", "POST", root+"/files", `{"path":"secret.txt","content":"aGVsbG8=","idempotency_key":"save-as-member"}`)
	var saved store.ProjectFile
	if w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &saved) != nil {
		t.Fatal(w.Code, w.Body)
	}
	suffix := "/file-versions/" + saved.Version + "/content"
	if w := request(t, s, "GET", "/v1/projects/"+foreign.ID+suffix, ""); w.Code != 404 {
		t.Fatalf("wrong project could fetch version: %d %s", w.Code, w.Body)
	}
	if w := humanRequest(t, s, "reader@example.com", "GET", root+suffix, ""); w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
	if w := request(t, s, "POST", root+"/members", `{"email":"reader@example.com","role":"member","revision":2,"action":"revoke"}`); w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
	if w := humanRequest(t, s, "reader@example.com", "GET", root+suffix, ""); w.Code != 404 {
		t.Fatalf("revoked member could fetch version: %d %s", w.Code, w.Body)
	}
	body, _ := json.Marshal(map[string]string{"path": saved.Path, "base_version": saved.Version})
	if w := humanRequest(t, s, "reader@example.com", "POST", root+"/files/delete", string(body)); w.Code != 404 {
		t.Fatalf("revoked member could delete page: %d %s", w.Code, w.Body)
	}
}

//go:build integration

package api

import (
	"agent-workbench/internal/projectfiles"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"bytes"
	"encoding/json"
	"os"
	"testing"
)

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

func TestRustFSAgentArchive(t *testing.T) {
	endpoint := os.Getenv("TEST_RUSTFS_ENDPOINT")
	if endpoint == "" {
		t.Skip("TEST_RUSTFS_ENDPOINT is unset")
	}
	backend, err := projectfiles.NewRustFS(endpoint, "harbormaster-project-files", os.Getenv("TEST_RUSTFS_ACCESS_KEY"), os.Getenv("TEST_RUSTFS_SECRET_KEY"))
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	if err := backend.EnsureBucket(ctx); err != nil {
		t.Fatal(err)
	}
	key := shared.NewID("project_") + "/work/test/result"
	data := bytes.Repeat([]byte("task output"), 200000)
	for range 2 {
		if err := projectfiles.SaveArchive(ctx, backend, key, data); err != nil {
			t.Fatal(err)
		}
	}
	if err := projectfiles.SaveArchive(ctx, backend, key, []byte("different")); err == nil {
		t.Fatal("replaced immutable archive")
	}
	got, err := projectfiles.ReadArchive(ctx, backend, key)
	if err != nil || !bytes.Equal(got, data) {
		t.Fatal("archive did not survive replay", err)
	}
}

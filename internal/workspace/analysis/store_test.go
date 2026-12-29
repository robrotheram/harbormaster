package analysis

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func handler(t *testing.T, python string) (*Store, http.Handler) {
	t.Helper()
	s := New(t.TempDir(), "test-token", python)
	mux := http.NewServeMux()
	s.Register(func(pattern string, handler http.HandlerFunc) { mux.HandleFunc(pattern, handler) })
	return s, mux
}

func call(t *testing.T, h http.Handler, method, route string, body io.Reader, status int) []byte {
	t.Helper()
	r := httptest.NewRequest(method, "/v1/analysis"+route, body)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != status {
		t.Fatalf("%s %s: got %d, want %d: %s", method, route, w.Code, status, w.Body.String())
	}
	return w.Body.Bytes()
}

func TestArtifactCatalogAndDeletion(t *testing.T) {
	s, h := handler(t, "")
	root, err := s.open()
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	const source = "result_squirrels"
	if err := root.Mkdir(source, 0700); err != nil {
		t.Fatal(err)
	}
	if err := root.WriteFile(source+"/metadata.json", []byte(`{"dataset_id":"result_squirrels","format":"parquet","columns":[{"name":"count","type":"BIGINT"}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	const spec = `{"schema_version":"1.0","artifact_id":"squirrel_counts","type":"table","title":"Counts","data":{"source_type":"query_result","reference":"result_squirrels"},"visualization":{"columns":[{"field":"count"}]}}`
	call(t, h, "POST", "/artifacts", strings.NewReader(spec), 201)
	call(t, h, "POST", "/artifacts", strings.NewReader(strings.Replace(spec, "squirrel_counts", "other_counts", 1)), 201)
	list := func() []byte { return call(t, h, "GET", "/artifacts", nil, 200) }
	if b := list(); !bytes.Contains(b, []byte("squirrel_counts")) || bytes.Contains(b, []byte(source)) {
		t.Fatalf("unexpected catalog: %s", b)
	}
	for range 2 {
		call(t, h, "POST", "/artifacts/squirrel_counts/delete", strings.NewReader("{}"), 200)
	}
	call(t, h, "GET", "/artifacts/squirrel_counts", nil, 404)
	call(t, h, "POST", "/artifacts/squirrel_counts/data", strings.NewReader("{}"), 404)
	call(t, h, "GET", "/artifacts/other_counts", nil, 200)
	call(t, h, "GET", "/results/"+source+"/schema", nil, 200)
	if b := list(); bytes.Contains(b, []byte("squirrel_counts")) || !bytes.Contains(b, []byte("other_counts")) {
		t.Fatalf("unexpected catalog after deletion: %s", b)
	}
}

func TestQueryCancellationReleasesSlot(t *testing.T) {
	python := filepath.Join(t.TempDir(), "engine")
	// Replace only the subprocess in this test so cancellation is deterministic.
	if err := os.WriteFile(python, []byte("#!/bin/sh\n: > started\nexec sleep 60\n"), 0700); err != nil {
		t.Fatal(err)
	}
	s, _ := handler(t, python)
	root, err := s.open()
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	if err := root.WriteFile("test.csv", []byte("x\n1\n"), 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	w := httptest.NewRecorder()
	req := httptest.NewRequest("GET", "/", nil).WithContext(ctx)
	done := make(chan bool, 1)
	go func() {
		done <- s.query(w, req, root, "test.csv", engineRequest{Format: "csv"}, &engineResult{})
	}()
	deadline := time.Now().Add(3 * time.Second)
	for {
		started, _ := filepath.Glob(filepath.Join(s.dir, ".query_*", "started"))
		if len(started) > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("query did not start")
		}
		time.Sleep(5 * time.Millisecond)
	}
	for range maxQueuedQueries - 1 {
		s.querySlots <- struct{}{}
	}
	busy := httptest.NewRecorder()
	if s.query(busy, req, root, "test.csv", engineRequest{}, &engineResult{}) || busy.Code != 429 {
		t.Fatalf("concurrent query admitted: %d", busy.Code)
	}
	cancel()
	select {
	case ok := <-done:
		if ok || w.Code != 504 {
			t.Fatalf("query survived cancellation: %d", w.Code)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("query process was not interrupted")
	}
	if len(s.querySlots) != maxQueuedQueries-1 || len(s.queryActive) != 0 {
		t.Fatal("query slot stayed occupied")
	}
}

func TestConcurrentProjectUploadsKeepStagingPrivate(t *testing.T) {
	project := t.TempDir()
	worker := func() http.Handler {
		s := NewWithProject(t.TempDir(), project, "test", "")
		mux := http.NewServeMux()
		s.Register(func(pattern string, h http.HandlerFunc) { mux.HandleFunc(pattern, h) })
		return mux
	}
	a, b := worker(), worker()
	reader, writer := io.Pipe()
	defer writer.Close()
	done := make(chan int, 1)
	go func() {
		w := httptest.NewRecorder()
		a.ServeHTTP(w, httptest.NewRequest("POST", "/v1/analysis/datasets/upload?name=a.csv", reader))
		done <- w.Code
	}()
	if _, err := writer.Write([]byte("x\n")); err != nil {
		t.Fatal(err)
	}
	call(t, b, "POST", "/datasets/upload?name=b.csv", strings.NewReader("x\n1\n"), 429)
	if entries, err := os.ReadDir(filepath.Join(project, "datasets")); err != nil || len(entries) != 1 || !strings.HasPrefix(entries[0].Name(), ".upload_") {
		t.Fatal("concurrent upload removed staging files", err)
	}
	if list := call(t, b, "GET", "/datasets", nil, 200); !bytes.Contains(list, []byte(`"items":[]`)) {
		t.Fatal("published unfinished dataset")
	}
	writer.CloseWithError(io.ErrUnexpectedEOF)
	if status := <-done; status != 400 {
		t.Fatal(status)
	}
	if entries, err := os.ReadDir(filepath.Join(project, "datasets")); err != nil || len(entries) != 0 {
		t.Fatal("abandoned upload", err)
	}
}

func TestDeleteSharedDataset(t *testing.T) {
	s := NewWithProject(t.TempDir(), t.TempDir(), "test-token", "")
	mux := http.NewServeMux()
	s.Register(func(pattern string, handler http.HandlerFunc) { mux.HandleFunc(pattern, handler) })
	root, err := s.openSource("dataset")
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	for _, id := range []string{"dataset_keep", "dataset_remove", "result_private"} {
		if err := root.Mkdir(id, 0700); err != nil {
			t.Fatal(err)
		}
		if err := root.WriteFile(id+"/metadata.json", []byte(`{"dataset_id":"`+id+`","format":"csv"}`), 0400); err != nil {
			t.Fatal(err)
		}
	}
	call(t, mux, "POST", "/datasets/result_private/delete", strings.NewReader("{}"), 404)
	call(t, mux, "POST", "/datasets/dataset_remove/delete", strings.NewReader("{}"), 200)
	call(t, mux, "GET", "/datasets/dataset_remove/schema", nil, 404)
	call(t, mux, "GET", "/datasets/dataset_keep/schema", nil, 200)
	if _, err := root.Stat("result_private"); err != nil {
		t.Fatal(err)
	}
}

// Package storetest opens an isolated SQLite metadata store for each test.
package storetest

import (
	"context"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"agent-workbench/internal/store"
)

var template = sync.OnceValues(func() ([]byte, error) {
	dir, err := os.MkdirTemp("", "storetest-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "template.db")
	db, err := store.Open(context.Background(), path)
	if err != nil {
		return nil, err
	}
	if err := db.DB.Close(); err != nil {
		return nil, err
	}
	return os.ReadFile(path)
})

// Open copies a freshly migrated template to a private test directory.
func Open(t testing.TB) *store.Store {
	t.Helper()
	data, err := template()
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "metadata.db")
	if err := os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	db, err := store.Open(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := db.DB.Close(); err != nil {
			t.Error(err)
		}
	})
	return db
}

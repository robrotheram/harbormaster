package provider

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha512"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

func TestLockedPackages(t *testing.T) {
	for _, arch := range []string{"amd64", "arm64"} {
		for _, name := range []string{"codex", "claude"} {
			p, err := lockedPackage("../../../workspace/package-lock.json", name, arch)
			if err != nil || !strings.Contains(p.url, name) || len(p.digest) != 128 {
				t.Fatalf("%s/%s: %+v %v", arch, name, p, err)
			}
			if name == "codex" && len(p.files) != 2 {
				t.Fatal("missing code mode host")
			}
		}
	}
	if _, err := lockedPackage("", "other", "amd64"); err == nil {
		t.Fatal("unknown provider accepted")
	}
}

func testBundle(t *testing.T, corruptFirst bool) (bundle, *atomic.Int32) {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tr := tar.NewWriter(gz)
	for _, name := range []string{"package/cli", "../outside"} {
		if err := tr.WriteHeader(&tar.Header{Name: name, Mode: 0644, Size: 3}); err != nil {
			t.Fatal(err)
		}
		if _, err := tr.Write([]byte("cli")); err != nil {
			t.Fatal(err)
		}
	}
	if err := tr.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if calls.Add(1) == 1 && corruptFirst {
			w.Write([]byte("bad"))
			return
		}
		w.Write(buf.Bytes())
	}))
	t.Cleanup(server.Close)
	return bundle{server.URL, fmt.Sprintf("%x", sha512.Sum512(buf.Bytes())), map[string]string{"package/cli": "cli"}}, &calls
}

func TestConcurrentInstallAndReadOnlyCache(t *testing.T) {
	dir := t.TempDir()
	p, calls := testBundle(t, false)
	var wg sync.WaitGroup
	for range 3 {
		wg.Go(func() {
			if err := p.install(t.Context(), dir); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if err := os.Remove(filepath.Join(dir, ".lock")); err != nil {
		t.Fatal(err)
	}
	if err := p.install(t.Context(), dir); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, ".lock")); !os.IsNotExist(err) || calls.Load() != 1 {
		t.Fatal("cache hit attempted to write or download")
	}
	entries, err := os.ReadDir(filepath.Join(dir, p.digest))
	if err != nil || len(entries) != 1 || entries[0].Name() != "cli" {
		t.Fatal("unexpected cache contents", entries, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "outside")); !os.IsNotExist(err) {
		t.Fatal("extracted unexpected member")
	}
}

func TestRejectIncompleteOrCorruptPackage(t *testing.T) {
	dir := t.TempDir()
	p, _ := testBundle(t, true)
	for _, want := range []string{"checksum mismatch", "incomplete provider package"} {
		p.files["package/helper"] = "helper"
		if err := p.install(t.Context(), dir); err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("wanted %s, got %v", want, err)
		}
		if entries, err := os.ReadDir(dir); err != nil || len(entries) != 1 || entries[0].Name() != ".lock" {
			t.Fatalf("left a partial install: %v %v", entries, err)
		}
	}
	delete(p.files, "package/helper")
	if err := p.install(t.Context(), dir); err != nil {
		t.Fatal(err)
	}
}

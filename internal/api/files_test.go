package api

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
)

func TestFileHandoffIsBoundedAuthorizedAndDoesNotOverwrite(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	source, destination := create(t, s, "source"), create(t, s, "destination")
	for _, id := range []string{source.ID, destination.ID} {
		if _, err := rt.StartConfigured(context.Background(), id, protocol.WorkspaceSpec{}); err != nil {
			t.Fatal(err)
		}
	}
	content := []byte{0, 1, 2, 255, 's', 'e', 'n', 't', 'i', 'n', 'e', 'l'}
	if err := os.WriteFile(filepath.Join(rt.base, source.ID, "files/report.bin"), content, 0600); err != nil {
		t.Fatal(err)
	}
	body := map[string]string{"source_id": source.ID, "destination_id": destination.ID, "source_path": "report.bin", "destination_path": "incoming/report.bin"}
	copyFile := func() int {
		b, _ := json.Marshal(body)
		return request(t, s, "POST", "/v1/file-handoffs", string(b)).Code
	}
	if status := copyFile(); status != 201 {
		t.Fatalf("copy status: %d", status)
	}
	dest := filepath.Join(rt.base, destination.ID, "files/incoming/report.bin")
	if b, err := os.ReadFile(dest); err != nil || !bytes.Equal(b, content) {
		t.Fatal("binary contents changed")
	}
	if copyFile() != 409 {
		t.Fatal("existing destination overwritten")
	}
	body["destination_path"] = "../workspace.db"
	if copyFile() != 400 {
		t.Fatal("path escape accepted")
	}
	body["destination_path"] = "incoming/another.bin"
	body["source_path"] = "../console-home/.codex/auth.json"
	if copyFile() != 400 {
		t.Fatal("credential path accepted")
	}
	body["source_path"] = "report.bin"
	body["destination_id"] = "ws_missing"
	if copyFile() != 404 {
		t.Fatal("unknown destination accepted")
	}
	body["destination_id"] = destination.ID
	rt.unknown = true
	if copyFile() != 409 {
		t.Fatal("unknown activity accepted")
	}
	rt.unknown = false
	// Platform metadata never stores project-file bodies or transfer paths.
	rows, _ := s.Store.Workspaces(context.Background())
	metadata, _ := json.Marshal(rows)
	if bytes.Contains(metadata, content) || bytes.Contains(metadata, []byte("report.bin")) {
		t.Fatal("content leaked into metadata")
	}
}

func TestFileHandoffRejectsOpenDestination(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	source, dest := create(t, s, "source"), create(t, s, "destination")
	dest.Connections = &shared.ConnectionPolicy{Mode: "open"}
	if err := s.Store.Save(t.Context(), dest); err != nil {
		t.Fatal(err)
	}
	s.Runtime = projectFilesNoRuntime{}
	body, _ := json.Marshal(map[string]string{"source_id": source.ID, "source_path": "report.txt", "destination_id": dest.ID, "destination_path": "report.txt"})
	w := request(t, s, "POST", "/v1/file-handoffs", string(body))
	if w.Code != 403 || !bytes.Contains(w.Body.Bytes(), []byte("OPEN_WORKER_TRANSFER_DENIED")) {
		t.Fatalf("open transfer: %d %s", w.Code, w.Body)
	}
}

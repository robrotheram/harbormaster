package store

import (
	"context"
	"path/filepath"
	"reflect"
	"testing"

	"agent-workbench/internal/shared"
)

func openStore(t *testing.T, path string) *Store {
	t.Helper()
	s, err := Open(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.DB.Close() })
	return s
}

func TestTaskMetadataCannotChangeWorkspace(t *testing.T) {
	t.Parallel()
	s := openStore(t, filepath.Join(t.TempDir(), "metadata.db"))
	first := shared.Task{ID: "task_id", WorkspaceID: "ws_a", State: "running"}
	if err := s.SaveTask(context.Background(), first); err != nil {
		t.Fatal(err)
	}
	forged := first
	forged.WorkspaceID = "ws_b"
	if err := s.SaveTask(context.Background(), forged); err != ErrOwnership {
		t.Fatal("task changed workspace")
	}
	items, err := s.Tasks(context.Background())
	if err != nil || len(items) != 1 || items[0].WorkspaceID != "ws_a" {
		t.Fatal("original task metadata changed")
	}
}

func TestDefaultProjectProvisioningPreservesNormalProjectMetadata(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "metadata.db")
	s := openStore(t, path)
	items, err := s.Projects(ctx)
	if err != nil || len(items) != 1 || items[0].ID != "default" || items[0].Name != "Workspaces" {
		t.Fatal("unexpected projects on a fresh store", items, err)
	}
	project, err := s.RenameProject(ctx, "default", "My project")
	if err != nil {
		t.Fatal(err)
	}
	reopened := openStore(t, path)
	persisted, err := reopened.Project(ctx, "default")
	if err != nil || !reflect.DeepEqual(persisted, project) {
		t.Fatal("reopen replaced the default project", persisted, err)
	}
}

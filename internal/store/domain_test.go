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

func TestDeletedWorkspaceRequiresVisibleOwnerAndProject(t *testing.T) {
	t.Parallel()
	s := openStore(t, filepath.Join(t.TempDir(), "deleted.db"))
	ctx := t.Context()
	ws := shared.Workspace{ID: "ws_a", HomeID: "home_a", ProjectID: "default", AgentOwner: "alice", AgentKind: "codex", State: "STOPPED"}
	if err := s.Create(ctx, ws, "test-delete"); err != nil {
		t.Fatal(err)
	}
	check := func(viewer, project, id string, want bool) {
		t.Helper()
		got, err := s.DeletedWorkspaceInProject(WithWorkspaceViewer(ctx, viewer), project, id)
		if err != nil || got != want {
			t.Fatalf("viewer %q project %q id %q: deleted=%v err=%v", viewer, project, id, got, err)
		}
	}
	check("alice", "default", ws.ID, false)
	if err := s.DeleteStopped(ctx, []shared.Workspace{ws}, ""); err != nil {
		t.Fatal(err)
	}
	check("alice", "default", ws.ID, true)
	check("alice", "other", ws.ID, false)
	check("alice", "default", "ws_unknown", false)
	check("bob", "default", ws.ID, false)
	check("", "default", ws.ID, false)
}

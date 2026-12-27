package store

import (
	"agent-workbench/internal/shared"
	"context"
	"path/filepath"
	"testing"
)

func TestBoardPersistenceAndArchive(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	dsn := filepath.Join(t.TempDir(), "board.db")
	s := openStore(t, dsn)
	item := BoardItem{ID: "work_a", ProjectID: "default", Stage: "archived", ArchivedFrom: "done", ExecutionState: "completed"}
	if err := s.SaveBoardItem(ctx, item, 0); err != nil {
		t.Fatal(err)
	}
	s.DB.Close()
	s = openStore(t, dsn)
	item, err := s.BoardItem(ctx, "default", "work_a")
	if err != nil || item.Stage != "archived" || item.Revision != 1 {
		t.Fatal(item, err)
	}
	if item.Effective(shared.WorkItem{ID: item.ID, ProjectID: item.ProjectID, State: "running"}).Stage != "archived" {
		t.Fatal("worker activity unarchived card")
	}
	if item.RemoteState() != "closed" {
		t.Fatal("archive lost prior status")
	}
	if err = s.SaveBoardItem(ctx, item, 0); err != ErrBoardConflict {
		t.Fatal("revision conflict lost", err)
	}
}

func TestFinishedWorkOverridesPlanningPlacement(t *testing.T) {
	t.Parallel()
	for _, state := range []string{"closed", "completed", "accepted"} {
		work := shared.WorkItem{State: state}
		for _, stage := range []string{"running", "archived"} {
			// Reproduce a move saved after the work was already closed.
			got := (BoardItem{Stage: stage, ExecutionState: state, ArchivedFrom: "running", Title: "Keep title", Revision: 4}).Effective(work)
			if got.RemoteState() != "closed" || got.Title != "Keep title" || got.Revision != 4 {
				t.Fatalf("%s/%s: unexpected finished card: %+v", state, stage, got)
			}
			resumed := got.Effective(shared.WorkItem{State: "running"})
			if stage == "archived" {
				if got.Stage != "archived" || got.ArchivedFrom != "done" || resumed.Stage != "archived" {
					t.Fatalf("%s: archive lost: %+v", state, got)
				}
			} else if got.Stage != "done" || resumed.Stage != "running" {
				t.Fatalf("%s: %s -> %s", state, got.Stage, resumed.Stage)
			}
		}
	}
}

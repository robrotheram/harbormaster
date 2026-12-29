package store

import (
	"errors"
	"path/filepath"
	"testing"

	"agent-workbench/internal/shared"
)

func TestPrivateDesignMigration(t *testing.T) {
	t.Parallel()
	s := openStore(t, filepath.Join(t.TempDir(), "legacy-design.db"))
	ctx := t.Context()
	const project = "default"
	_, err := s.SaveDesignViewTurn(ctx, project, 0, "operator", "legacy question", shared.DesignReply{Brief: "legacy brief", Proposal: "legacy reply"}, false, "", nil, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.CreateDesignThread(ctx, project, DesignThread{ID: "fork", Title: "Legacy fork", Fork: 1}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SaveDesignReport(ctx, project, 0, "# Shared"); err != nil {
		t.Fatal(err)
	}
	// Roll back the ownership and feature columns, then migrate a populated room.
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for _, stmt := range []string{"DROP INDEX design_thread_feature", "ALTER TABLE design_threads DROP COLUMN feature_id", "DROP INDEX design_thread_owner", "ALTER TABLE design_threads DROP COLUMN owner_id"} {
		if _, err := tx.ExecContext(ctx, stmt); err != nil {
			t.Fatal(err)
		}
	}
	if err := migratePrivateDesignThreads(ctx, tx); err != nil {
		t.Fatal(err)
	}
	if err := migrateFeatureDesignThreads(ctx, tx); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	for _, actor := range []string{"operator", "alice"} {
		index, err := s.DesignThreadIndex(ctx, project, actor, false)
		if err != nil || len(index.Items) != 1 || index.Items[0].ID != "" {
			t.Fatal(index, err)
		}
		if _, err := s.ResolveDesignThread(ctx, project, actor, "fork", false); !errors.Is(err, ErrNotFound) {
			t.Fatal("legacy fork assigned an owner", err)
		}
	}
	audit, err := s.DesignThreadIndex(ctx, project, "admin", true)
	if err != nil || len(audit.Items) != 3 || audit.Items[1].Owner != "" || audit.Items[2].Owner != "" {
		t.Fatal(audit, err)
	}
	legacy, err := s.DesignThreadRoom(ctx, project, "fork", -1)
	if err != nil || legacy.Brief != "legacy brief" || len(legacy.Turns) != 1 || legacy.Turns[0].Reply != "legacy reply" {
		t.Fatal(legacy, err)
	}
	current, err := s.DesignRoom(ctx, project, -1)
	if err != nil || current.Brief != "" || len(current.Turns) != 0 || current.Report != "# Shared" {
		t.Fatal("new operator main should see only the shared report", current, err)
	}
}

func testPrivateDesignMain(t *testing.T, s *Store) {
	ctx := t.Context()
	const project = "prj_personal_design"
	if err := s.CreateProject(ctx, shared.Project{ID: project, Name: "Private discussions"}, "personal-design"); err != nil {
		t.Fatal(err)
	}
	resolve := func(actor string) string {
		t.Helper()
		id, err := s.ResolveDesignThread(ctx, project, actor, "", false)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	alice, bob := resolve("alice"), resolve("bob")
	if _, err := s.SaveDesignViewTurn(ctx, project, 0, "alice", "secret", shared.DesignReply{Brief: "secret brief"}, false, "", nil, alice); err != nil {
		t.Fatal(err)
	}
	for _, thread := range []string{resolve("operator"), bob} {
		room, err := s.DesignThreadRoom(ctx, project, thread, -1)
		if err != nil || room.Brief != "" || len(room.Turns) != 0 {
			t.Fatal("first private reply leaked to another main", room, err)
		}
	}
	fork := DesignThread{ID: "branch", Title: "Fork from personal main", Fork: 1}
	if _, err := s.CreateOwnedDesignThread(ctx, project, "alice", fork); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateOwnedDesignThread(ctx, project, "bob", fork); !errors.Is(err, ErrNotFound) {
		t.Fatal("cross-owner fork retry", err)
	}
	if err := s.SetConversationPin(ctx, project, "alice", "design", "", true); err != nil {
		t.Fatal(err)
	}
	if threads, err := s.DashboardDesignThreads(ctx, "alice", true); err != nil || len(threads) != 2 || threads[0].ID != fork.ID || threads[1].ID != "" || !threads[1].Pinned {
		t.Fatal(threads, err)
	}
	if err := s.ChangeOwnedDesignThreadState(ctx, project, "alice", "", "archived", 2); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateOwnedDesignThread(ctx, project, "alice", fork); err != nil {
		t.Fatal("fork retry after resetting main", err)
	}
	if threads, err := s.DashboardDesignThreads(ctx, "alice", true); err != nil || len(threads) != 1 || threads[0].ID != fork.ID {
		t.Fatal(threads, err)
	}
	if _, err := s.SaveDesignViewTurn(ctx, project, 2, "alice", "late", shared.DesignReply{Brief: "obsolete"}, false, "", nil, alice); !errors.Is(err, ErrNotFound) {
		t.Fatal("stale inference saved after main reset", err)
	}
	if _, err := s.SaveDesignViewTurn(ctx, project, 2, "bob", "parallel", shared.DesignReply{Brief: "bob's brief"}, false, "", nil, bob); err != nil {
		t.Fatal("another user's generation blocked a parallel reply", err)
	}
	index, err := s.DesignThreadIndex(ctx, project, "alice", false)
	if err != nil || index.MainGeneration != 3 || index.mainHasContent || len(index.Items) != 3 {
		t.Fatal(index, err)
	}
	index, err = s.DesignThreadIndex(ctx, project, "bob", false)
	if err != nil || index.MainGeneration != 0 || !index.mainHasContent || len(index.Items) != 1 {
		t.Fatal(index, err)
	}
	if err := s.SaveOwnedDesignProposal(ctx, project, "alice", DesignTicket{ID: "task", Author: "alice", Title: "Private task"}); err != nil {
		t.Fatal(err)
	}
	if tickets, err := s.OwnedDesignTickets(ctx, project, "bob"); err != nil || len(tickets) != 0 {
		t.Fatal(tickets, err)
	}
	if err := s.SaveOwnedDesignProposal(ctx, project, "bob", DesignTicket{ID: "task", Version: 1, Title: "Not my task"}); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
	if err := s.SaveOwnedDesignProposal(ctx, project, "alice", DesignTicket{ID: "task", Version: 1, Title: "Updated task"}); err != nil {
		t.Fatal(err)
	}
}

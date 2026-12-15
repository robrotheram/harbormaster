package store

import (
	"errors"
	"path/filepath"
	"testing"

	"agent-workbench/internal/shared"
)

func TestSQLiteWorkspaceAdmission(t *testing.T) {
	dsn := filepath.Join(t.TempDir(), "metadata.db")
	first, err := Open(t.Context(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer first.DB.Close()
	testWorkspaceAdmission(t, first, dsn)
}

func testWorkspaceAdmission(t *testing.T, first *Store, dsn string) {
	ctx := t.Context()
	second, err := Open(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer second.DB.Close()
	project := shared.Project{ID: "admission", Name: "Admission"}
	if err = first.CreateProject(ctx, project, "admission"); err != nil {
		t.Fatal(err)
	}
	limits := shared.WorkspaceLimits{CreatedPerProject: 1, CPU: 1}
	ws := func(id string) shared.Workspace {
		return shared.Workspace{ID: id, ProjectID: project.ID, HomeID: id, AgentKind: "codex", State: "STOPPED", CPULimit: 1, MemoryLimitBytes: 512}
	}
	type outcome struct {
		row shared.Workspace
		err error
	}
	results := make(chan outcome, 2)
	start := make(chan struct{})
	for i, db := range []*Store{first, second} {
		row := ws([]string{"quota_a", "quota_b"}[i])
		go func() {
			<-start
			results <- outcome{row, db.CreateLimited(shared.WithWorkspaceQuotaUser(ctx, "owner"), row, row.ID, limits)}
		}()
	}
	close(start)
	ok, denied := <-results, <-results
	if denied.err == nil {
		ok, denied = denied, ok
	}
	var over shared.WorkspaceLimitError
	if ok.err != nil || !errors.As(denied.err, &over) || over.Scope != "project_created" {
		t.Fatalf("concurrent admissions: %v / %v", ok.err, denied.err)
	}
	w := ok.row
	w.State = "STARTING"
	if err = second.ReserveWorkspace(shared.WithWorkspaceQuotaUser(ctx, "other"), &w, limits); err != nil || w.QuotaUserID != "owner" || w.QuotaOperation == "" {
		t.Fatal("reserve original owner", w, err)
	}
	defaults := shared.WorkerLimitDefaults{Global: 4, Project: 2}
	before, err := first.WorkerLimits(ctx, project.ID, defaults)
	if err != nil || before.Global != (shared.WorkerLimit{SoftLimit: 4, Running: 1}) || before.Project != (shared.WorkerLimit{SoftLimit: 2, Running: 1}) {
		t.Fatal(before, err)
	}
	for id, limit := range map[string]int{"": 5, project.ID: 0} {
		if err := first.SetWorkerLimit(ctx, id, limit); err != nil {
			t.Fatal(err)
		}
	}
	after, err := second.WorkerLimits(ctx, project.ID, defaults)
	if err != nil || after.Project.SoftLimit != 0 || after.Global.SoftLimit != 5 {
		t.Fatal(after, err)
	}
	other, err := second.WorkerLimits(ctx, "default", defaults)
	if err != nil || other.Project.SoftLimit != 2 || other.Project.Running != 0 || other.Global != after.Global {
		t.Fatal(other, err)
	}
	token := w.QuotaOperation
	w.State = "ERROR"
	if err = second.Save(ctx, w); err != nil {
		t.Fatal(err)
	}
	peer := ws("quota_peer")
	if err = first.Create(shared.WithWorkspaceQuotaUser(ctx, "owner"), peer, peer.ID); err != nil {
		t.Fatal(err)
	}
	starts, err := first.PendingStarts(ctx, map[string]bool{peer.ID: true, w.ID: true})
	if err != nil || starts[project.ID] != 1 {
		t.Fatal(starts, err)
	}
	peer.State = "STARTING"
	if err = first.ReserveWorkspace(ctx, &peer, limits); !errors.As(err, &over) || over.Scope != "global_cpu" {
		t.Fatal("failed start released capacity", err)
	}
	w.State = "STARTING"
	if err = first.ReserveWorkspace(ctx, &w, limits); err != nil || w.QuotaOperation != token {
		t.Fatal("retry created second reservation", err)
	}
	w.State = "READY"
	if err = first.Save(ctx, w); err != nil {
		t.Fatal(err)
	}
	w.State = "STOPPED"
	if err = second.Save(ctx, w); err != nil {
		t.Fatal(err)
	}
	if err = first.DeleteStopped(ctx, []shared.Workspace{w}, ""); err != nil {
		t.Fatal(err)
	}
	peer.State = "STARTING"
	if err = second.ReserveWorkspace(ctx, &peer, limits); err != nil {
		t.Fatal(err)
	}
	limits.CPU = 2
	legacy := ws("quota_legacy")
	if err = first.Create(ctx, legacy, legacy.ID); err != nil {
		t.Fatal(err)
	}
	legacy.State = "STARTING"
	if err = second.ReserveWorkspace(shared.WithWorkspaceQuotaUser(ctx, "owner"), &legacy, limits); err != nil || legacy.QuotaUserID != "" {
		t.Fatal("legacy attribution", legacy, err)
	}
}

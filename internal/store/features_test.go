package store

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/shared"
)

func TestFeaturePersistence(t *testing.T) {
	s, err := Open(t.Context(), ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer s.DB.Close()
	testFeatureStore(t, s)
}
func testFeatureStore(t *testing.T, s *Store) {
	t.Helper()
	ctx := t.Context()
	p := shared.Project{ID: "project_feature", Name: "Feature store", CreatedAt: time.Now().UTC()}
	if err := s.CreateProject(ctx, p, "feature-contract"); err != nil {
		t.Fatal(err)
	}
	f := Feature{ID: "feature_one", ProjectID: p.ID, FeatureBrief: FeatureBrief{Title: "Refund once"}, UpdatedAt: p.CreatedAt}
	task := &shared.BoardCreate{ProjectID: p.ID, Kind: "software", Title: "Write test", IdempotencyKey: "feature-task"}
	if err := s.SaveFeature(ctx, &f, task, "tester"); err != nil {
		t.Fatal(err)
	}
	stored, err := s.WorkFeature(ctx, p.ID, f.WorkIDs[0])
	if err != nil || stored.Title != f.Title || stored.Revision != 1 {
		t.Fatal(stored, err)
	}
	if err = s.SaveFeature(ctx, &f, nil, ""); err != nil {
		t.Fatal(err)
	}
	if err = s.SaveFeature(ctx, &stored, nil, ""); !errors.Is(err, ErrFeatureConflict) {
		t.Fatal("stale feature accepted", err)
	}
	other := Feature{ID: "feature_two", ProjectID: p.ID, WorkIDs: f.WorkIDs}
	if err = s.SaveFeature(ctx, &other, nil, ""); !errors.Is(err, ErrFeatureConflict) {
		t.Fatal("double link", err)
	}
	if _, err = s.Feature(ctx, p.ID, other.ID); !errors.Is(err, ErrNotFound) {
		t.Fatal("partial write", err)
	}
	t.Run("provider completion", func(t *testing.T) { testProviderCompletion(t, s, f) })
}

// Exercise this transaction on SQLite and in the isolated PostgreSQL schema.
func testProviderCompletion(t *testing.T, s *Store, f Feature) {
	ctx := t.Context()
	repo := orchestration.Repository{DB: s.DB}
	task := &shared.BoardCreate{ProjectID: f.ProjectID, Kind: "software", Title: "Update API", IdempotencyKey: "feature-api"}
	if err := s.SaveFeature(ctx, &f, task, "tester"); err != nil {
		t.Fatal(err)
	}
	f.Snapshot = &FeatureSnapshot{Attempts: map[string]string{}, Number: 1}
	for _, id := range f.WorkIDs {
		item, err := repo.Work(ctx, f.ProjectID, id)
		if err != nil {
			t.Fatal(err)
		}
		before := item
		item.LatestAttemptID = shared.NewID("attempt_")
		f.Snapshot.Attempts[id] = item.LatestAttemptID
		item.FileSpace, item.State = "worktree", "awaiting_review"
		item.Approval = &shared.WorktreeApproval{Attempt: item.LatestAttemptID, Reviewer: "local-reviewer"}
		if err := repo.ReplaceWork(ctx, before, item); err != nil {
			t.Fatal(err)
		}
		a := shared.WorkAttempt{ID: item.LatestAttemptID, WorkItemID: id, FileSpace: item.FileSpace, State: item.State, Approvals: []shared.WorktreeApproval{*item.Approval}}
		data, err := json.Marshal(a)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = s.DB.ExecContext(ctx, `INSERT INTO work_attempts(id,work_item_id,project_id,workspace_id,delivery_key,metadata) VALUES($1,$2,$3,'worker','test',$4)`, a.ID, id, f.ProjectID, string(data)); err != nil {
			t.Fatal(err)
		}
	}
	f.Stage = "accepted"
	if err := s.SaveFeature(ctx, &f, nil, ""); err != nil {
		t.Fatal(err)
	}
	f.UpdatedAt = f.UpdatedAt.Add(time.Minute)
	f.Stage = "integrated"
	f.History = append(f.History, FeatureEvent{Action: "provider_integration", Actor: "sam", At: f.UpdatedAt})
	f.Snapshot.Landed = map[string]string{"api": strings.Repeat("a", 40)}
	originalRevision := f.Revision
	first, second := f.WorkIDs[0], f.WorkIDs[1]
	cards, err := s.BoardItems(ctx, f.ProjectID, second, first)
	if err != nil || cards[0].Title != "Update API" || cards[1].Title != "Write test" || cards[0].Number != 1 || cards[1].Number != 2 {
		t.Fatal("linked tasks out of order or missing references", cards, err)
	}
	checkRollback := func() {
		t.Helper()
		if err := s.SaveProviderIntegration(ctx, &f, "sam"); !errors.Is(err, ErrFeatureConflict) {
			t.Fatal("expected conflict", err)
		}
		saved, err := s.WorkFeature(ctx, f.ProjectID, first)
		if err != nil || saved.Revision != originalRevision || saved.Stage != "accepted" || len(saved.Snapshot.Landed) > 0 {
			t.Fatal("partial feature", saved, err)
		}
		item, err := repo.Work(ctx, f.ProjectID, first)
		if err != nil || item.State != "awaiting_review" || item.ProviderIntegration != nil || item.Approval == nil {
			t.Fatal("partial completion", item, err)
		}
		a, err := repo.Attempt(ctx, f.ProjectID, first, item.LatestAttemptID)
		if err != nil || a.ReviewState != "" || a.ReviewedBy != "" {
			t.Fatal("partial attempt", a, err)
		}
	}
	setActive := func(worker any) {
		t.Helper()
		if _, err := s.DB.ExecContext(ctx, `UPDATE work_attempts SET active_workspace=$1 WHERE id=$2`, worker, f.Snapshot.Attempts[second]); err != nil {
			t.Fatal(err)
		}
	}
	setActive("worker")
	checkRollback()
	setActive(nil)
	attempt := f.Snapshot.Attempts[second]
	f.Snapshot.Attempts[second] = "superseded"
	checkRollback()
	f.Snapshot.Attempts[second] = attempt
	f.WorkIDs = f.WorkIDs[:1]
	delete(f.Snapshot.Attempts, second)
	checkRollback()
	f.WorkIDs = append(f.WorkIDs, second)
	f.Snapshot.Attempts[second] = attempt
	current, err := repo.Work(ctx, f.ProjectID, second)
	if err != nil {
		t.Fatal(err)
	}
	changed := current
	changed.State = "changes_requested"
	if err := repo.ReplaceWork(ctx, current, changed); err != nil {
		t.Fatal(err)
	}
	checkRollback()
	if err := repo.ReplaceWork(ctx, changed, current); err != nil {
		t.Fatal(err)
	}
	f.Revision--
	checkRollback()
	f.Revision = originalRevision
	if err := s.SaveProviderIntegration(ctx, &f, "sam"); err != nil {
		t.Fatal(err)
	}
	for _, id := range f.WorkIDs {
		saved, err := s.WorkFeature(ctx, f.ProjectID, id)
		if err != nil || saved.Stage != "integrated" || saved.Revision != originalRevision+1 || saved.Snapshot.Landed["api"] != f.Snapshot.Landed["api"] {
			t.Fatal(saved, err)
		}
		item, err := repo.Work(ctx, f.ProjectID, id)
		want := shared.ProviderIntegration{Attempt: f.Snapshot.Attempts[id], FeatureID: f.ID, Actor: "sam", At: f.UpdatedAt}
		if err != nil || item.State != "completed" || item.Approval != nil || item.ProviderIntegration == nil || *item.ProviderIntegration != want || !item.UpdatedAt.Equal(f.UpdatedAt) {
			t.Fatal(item, err)
		}
		a, err := repo.Attempt(ctx, f.ProjectID, id, item.LatestAttemptID)
		if err != nil || a.ReviewState != "accepted" || a.ReviewedBy != "sam" || !a.UpdatedAt.Equal(f.UpdatedAt) || len(a.Approvals) != 1 || a.Approvals[0].IntegratedAt != nil {
			t.Fatal(a, err)
		}
	}
}

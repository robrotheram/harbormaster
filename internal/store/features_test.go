package store

import (
	"agent-workbench/internal/shared"
	"errors"
	"testing"
	"time"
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
}

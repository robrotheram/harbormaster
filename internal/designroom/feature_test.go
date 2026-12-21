package designroom

import (
	"strings"
	"testing"
	"unicode/utf8"

	"agent-workbench/internal/store"
)

func TestFeatureContextBudget(t *testing.T) {
	t.Parallel()
	long := strings.Repeat("設計 🏗️", 2000)
	f := store.Feature{Stage: "changes_requested", Brief: 42, FeatureBrief: store.FeatureBrief{
		Title: long, Example: long, Exclusions: long, Design: long, Risk: "critical",
		Services: []string{long}, TestServices: []string{long}, Contracts: []string{long},
	}}
	tasks := make([]store.FeatureTaskStatus, 16)
	for i := range tasks {
		tasks[i] = store.FeatureTaskStatus{Number: 1000 + i, State: "awaiting_review", Title: long}
	}
	scene := FeatureContext(f, tasks, "person", "unavailable")
	if len(scene) > 6000 || !utf8.ValidString(scene) || strings.Count(scene, "awaiting_review") != len(tasks) || !strings.Contains(scene, "#1015") {
		t.Fatalf("scene size %d, expected valid text and a status for all 16 tasks", len(scene))
	}
}

func TestFeatureContextDescribesTheViewersRole(t *testing.T) {
	t.Parallel()
	f := store.Feature{FeatureBrief: store.FeatureBrief{Owner: "alice", Reviewer: "bob", Risk: "shared"}}
	tasks := []store.FeatureTaskStatus{{Title: "Refund", State: "in_progress", YouControl: true}, {Title: "Ticket", State: "awaiting_review", YouReview: true}}
	scene := FeatureContext(f, tasks, "bob", "")
	for _, want := range []string{"feature owner=false, tester=true", "you control=true", "reviewer=you", "ready to start"} {
		if !strings.Contains(scene, want) {
			t.Errorf("missing %q in %q", want, scene)
		}
	}
	for _, hidden := range []string{"alice", "bob", "in_progress", "running"} {
		if strings.Contains(scene, hidden) {
			t.Errorf("unexpected %q in %q", hidden, scene)
		}
	}
	f.Risk, f.Owner, f.Reviewer = "local", "", ""
	if scene = FeatureContext(f, nil, "", ""); !strings.Contains(scene, "feature owner=true, tester=true") {
		t.Fatal("operator owns local testing", scene)
	}
}

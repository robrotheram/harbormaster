package store

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
)

func TestFeatureMetadataKeepsDecisionsBeforeFiles(t *testing.T) {
	t.Parallel()
	var files []shared.FeatureFile
	for range 100 {
		files = append(files, shared.FeatureFile{WorkID: "work_a", WorktreeReviewFile: shared.WorktreeReviewFile{
			Path: "reserve.go", Status: "M", Fingerprint: strings.Repeat("a", 64),
		}})
	}
	snap := FeatureSnapshot{FeatureCandidate: shared.FeatureCandidate{Evidence: &shared.FeatureEvidence{Files: files}}}
	f := Feature{Snapshot: &snap, Previous: []FeatureSnapshot{snap}, History: []FeatureEvent{{Action: "fail", Note: strings.Repeat("x", 505<<10)}}}
	data, err := f.metadata()
	var saved Feature
	if err != nil || json.Unmarshal(data, &saved) != nil || len(saved.History) != 1 || saved.History[0] != f.History[0] ||
		saved.Snapshot.Evidence != nil || saved.Previous[0].Evidence != nil {
		t.Fatal("large advisory evidence displaced review history", err)
	}
	f.History[0].Note = strings.Repeat("x", 513<<10)
	if _, err := f.metadata(); !errors.Is(err, ErrFeatureSize) {
		t.Fatal("record limit no longer enforced", err)
	}
}

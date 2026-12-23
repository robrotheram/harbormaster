package api

import (
	"slices"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func TestFeatureFileDelta(t *testing.T) {
	t.Parallel()
	file := func(task, path, status, value string) shared.FeatureFile {
		return shared.FeatureFile{WorkID: task, Repository: "web", WorktreeReviewFile: shared.WorktreeReviewFile{
			Path: "web/" + path, Status: status, Fingerprint: strings.Repeat(value, 64),
		}}
	}
	unchanged := file("work_first", "shared.ts", "M", "a")
	removed := file("work_second", "shared.ts", "M", "b")
	added := file("work_first", "old.ts", "D", "c")
	f := store.Feature{Snapshot: &store.FeatureSnapshot{Number: 2}, Previous: []store.FeatureSnapshot{{Number: 1}}}
	f.Previous[0].Evidence = &shared.FeatureEvidence{Files: []shared.FeatureFile{unchanged, removed}}
	f.Snapshot.Evidence = &shared.FeatureEvidence{Files: []shared.FeatureFile{unchanged, added}}
	d := newFeatureView(f).FileDelta
	if d == nil || !slices.Equal(d.Changed, []featurePath{reviewPath(added)}) || !slices.Equal(d.Removed, []featurePath{reviewPath(removed)}) {
		t.Fatalf("unexpected task diff %+v", d)
	}
	f.Snapshot.Evidence.Files = []shared.FeatureFile{}
	if d = newFeatureView(f).FileDelta; d == nil || d.Changed == nil || len(d.Removed) != 2 {
		t.Fatal("an empty review can still remove earlier changes", d)
	}
	for _, missing := range []*shared.FeatureEvidence{nil, {}, {Files: []shared.FeatureFile{unchanged}, Truncated: true}} {
		f.Snapshot.Evidence = missing
		if newFeatureView(f).FileDelta != nil {
			t.Fatal("comparison included a partial or legacy candidate")
		}
	}
}

func TestFeatureEvidenceValidation(t *testing.T) {
	t.Parallel()
	file := shared.FeatureFile{WorkID: "work_a", Repository: "web", WorktreeReviewFile: shared.WorktreeReviewFile{
		Path: "web/index.ts", Status: "M", Fingerprint: strings.Repeat("a", 64),
	}}
	c := shared.FeatureCandidate{
		Versions: map[string]string{"work_a": "version"}, Repositories: []shared.FeatureTree{{}, {Name: "web", Changed: true}},
		Evidence: &shared.FeatureEvidence{Files: []shared.FeatureFile{file}},
	}
	if !validFeatureEvidence(c) {
		t.Fatal("valid evidence refused")
	}
	for _, mutate := range []func(*shared.FeatureFile){
		func(f *shared.FeatureFile) { f.Path = "web/.env" },
		func(f *shared.FeatureFile) { f.Path = "web/work-requests/private" },
		func(f *shared.FeatureFile) { f.Path = "other/index.ts" },
		func(f *shared.FeatureFile) { f.WorkID = "work_other" },
		func(f *shared.FeatureFile) { f.Repository = "other" },
		func(f *shared.FeatureFile) { f.Fingerprint = strings.Repeat("x", 64) },
		func(f *shared.FeatureFile) { f.Status = "patch" },
	} {
		bad := file
		mutate(&bad)
		c.Evidence.Files = []shared.FeatureFile{bad}
		if validFeatureEvidence(c) {
			t.Fatalf("accepted invalid review evidence %+v", bad)
		}
	}
	c.Evidence.Files = []shared.FeatureFile{file, file}
	if validFeatureEvidence(c) {
		t.Fatal("accepted duplicate file")
	}
}

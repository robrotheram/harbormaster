package api

import (
	"encoding/hex"
	"encoding/json"
	"strings"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

type featurePath struct {
	WorkID     string `json:"work_id"`
	Repository string `json:"repository"`
	Path       string `json:"path"`
}

func reviewPath(f shared.FeatureFile) featurePath {
	return featurePath{f.WorkID, f.Repository, f.Path}
}

// Keep only reviewable paths that belong to this exact candidate. Evidence
// is optional and can never substitute for a version or tree comparison.
func validFeatureEvidence(c shared.FeatureCandidate) bool {
	if c.Evidence == nil || c.Evidence.Files == nil {
		return false
	}
	data, err := json.Marshal(c.Evidence.Files)
	if err != nil || len(data) > shared.FeatureEvidenceLimit {
		return false
	}
	changed := map[string]bool{}
	for _, repo := range c.Repositories {
		changed[repo.Name] = repo.Changed
	}
	seen := map[featurePath]bool{}
	for _, f := range c.Evidence.Files {
		key := reviewPath(f)
		if seen[key] || c.Versions[f.WorkID] == "" || !changed[f.Repository] ||
			!shared.ValidProjectFile(f.Path) || strings.Contains("/"+f.Path+"/", "/work-requests/") ||
			len(c.Repositories) > 1 && f.Repository != "" && !strings.HasPrefix(f.Path, f.Repository+"/") ||
			len(f.Status) != 1 || !strings.Contains("ADMT", f.Status) || len(f.Fingerprint) != 64 {
			return false
		}
		if _, err := hex.DecodeString(f.Fingerprint); err != nil {
			return false
		}
		seen[key] = true
	}
	return true
}

type featureFileDelta struct {
	Previous int           `json:"previous"`
	Changed  []featurePath `json:"changed"`
	Removed  []featurePath `json:"removed"`
}

// Compare saved task diffs in review order. A deletion in Git is a changed
// entry. Removed means the path no longer appears in that task's proposal.
func newFeatureView(f store.Feature) featureView {
	view := featureView{Feature: f}
	if f.Snapshot == nil || len(f.Previous) == 0 {
		return view
	}
	prior := f.Previous[len(f.Previous)-1]
	before, after := prior.Evidence, f.Snapshot.Evidence
	if prior.Number+1 != f.Snapshot.Number || before == nil || after == nil ||
		before.Truncated || after.Truncated || before.Files == nil || after.Files == nil {
		return view
	}
	delta := &featureFileDelta{Previous: prior.Number, Changed: []featurePath{}, Removed: []featurePath{}}
	old := make(map[featurePath]string, len(before.Files))
	for _, file := range before.Files {
		old[reviewPath(file)] = file.Fingerprint
	}
	for _, file := range after.Files {
		key := reviewPath(file)
		if old[key] != file.Fingerprint {
			delta.Changed = append(delta.Changed, key)
		}
		delete(old, key)
	}
	for _, file := range before.Files {
		key := reviewPath(file)
		if _, ok := old[key]; ok {
			delta.Removed = append(delta.Removed, key)
		}
	}
	view.FileDelta = delta
	return view
}

package shared

import "strings"

// FeatureCandidateQuery stays on the controller channel. The API resolves work
// IDs from the feature, never from a caller-supplied checkout path.
type FeatureCandidateQuery struct {
	WorkIDs []string `json:"work_ids"`
	Source  bool     `json:"source,omitempty"`
}

func (q FeatureCandidateQuery) Valid() bool {
	if len(q.WorkIDs) == 0 || len(q.WorkIDs) > 16 {
		return false
	}
	seen := map[string]bool{}
	for _, id := range q.WorkIDs {
		if !ValidID(id) || !strings.HasPrefix(id, "work_") || seen[id] {
			return false
		}
		seen[id] = true
	}
	return true
}

type FeatureTree struct {
	Name    string `json:"name"`
	Target  string `json:"target"`
	Tree    string `json:"tree"`
	Changed bool   `json:"changed"`
}

type FeatureCandidate struct {
	// Inputs bind each task to its own branch and tree, independently of Main.
	Inputs       map[string]string `json:"inputs"`
	Versions     map[string]string `json:"versions"`
	Repositories []FeatureTree     `json:"repositories"`
	Source       []byte            `json:"source,omitempty"`
}

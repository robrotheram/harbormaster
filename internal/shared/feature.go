package shared

import (
	"regexp"
	"strings"
)

// FeatureCandidateQuery stays on the controller channel. The API resolves work
// IDs from the feature, never from a caller-supplied checkout path.
type FeatureCandidateQuery struct {
	Targets  map[string]string `json:"targets,omitempty"`
	Landed   map[string]string `json:"landed,omitempty"`
	WorkIDs  []string          `json:"work_ids"`
	Source   bool              `json:"source,omitempty"`
	Evidence bool              `json:"evidence,omitempty"`
}

var featureCommitID = regexp.MustCompile(`^([0-9a-f]{40}|[0-9a-f]{64})$`)

func (q FeatureCandidateQuery) Valid() bool {
	if !ValidReviewTargets(q.Targets) || len(q.WorkIDs) == 0 || len(q.WorkIDs) > 16 || len(q.Landed) > 17 {
		return false
	}
	for repo, commit := range q.Landed {
		if !featureCommitID.MatchString(commit) || repo != "" && !ValidProjectRepositories([]ProjectRepository{{Name: repo}}) {
			return false
		}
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
	Branch  string `json:"branch,omitempty"`
	Target  string `json:"target"`
	Tree    string `json:"tree"`
	Changed bool   `json:"changed"`
	// A single committed task can be matched to a provider source revision.
	SourceHead string `json:"source_head,omitempty"`
}

// Limit optional review metadata independently of the feature's decision history.
const FeatureEvidenceLimit = 64 << 10

type FeatureFile struct {
	WorkID     string `json:"work_id"`
	Repository string `json:"repository"`
	WorktreeReviewFile
}

// An empty Files array records a complete, empty review. Missing evidence
// means the worker could not supply a file list for this candidate.
type FeatureEvidence struct {
	Files     []FeatureFile `json:"files"`
	Truncated bool          `json:"truncated,omitempty"`
}

type FeatureCandidate struct {
	// Inputs bind each task to its own branch and tree, independently of Main.
	Inputs       map[string]string `json:"inputs"`
	Versions     map[string]string `json:"versions"`
	Repositories []FeatureTree     `json:"repositories"`
	Landed       map[string]string `json:"landed,omitempty"`
	Evidence     *FeatureEvidence  `json:"evidence,omitempty"`
	Source       []byte            `json:"source,omitempty"`
}

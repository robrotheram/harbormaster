package api

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"slices"
	"strconv"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

var errTasksIntegrated = &shared.CodedError{Status: 409, Code: "FEATURE_NOT_READY"}

type candidateConflict struct {
	shared.CodedError
	paths []string
}

func (s *Server) featureSnapshot(ctx context.Context, f store.Feature, q shared.FeatureCandidateQuery) (store.FeatureSnapshot, error) {
	snap := store.FeatureSnapshot{Brief: f.Brief, Attempts: map[string]string{}}
	var active []string
	repo := s.workRepository()
	for _, id := range f.WorkIDs {
		item, err := repo.Work(ctx, f.ProjectID, id)
		if err != nil {
			return snap, workFailure.wrap(err)
		}
		snap.Attempts[id] = item.LatestAttemptID
		if f.TaskIntegrated(item) {
			continue
		}
		if item.State != "awaiting_review" || item.FileSpace != "worktree" || item.LatestAttemptID == "" {
			return snap, featureError("FEATURE_NOT_READY")
		}
		if f.Risk != "local" && (f.Reviewer == "" || f.Reviewer == item.ControllerID || f.Reviewer == f.Owner) {
			return snap, featureError("FEATURE_REVIEWER_REQUIRED")
		}
		active = append(active, id)
	}
	if len(active) == 0 {
		return snap, errTasksIntegrated
	}
	project, err := s.Store.Project(ctx, f.ProjectID)
	if err != nil {
		return snap, notFound
	}
	q.WorkIDs, q.Targets = active, f.Targets
	status, data, err := s.readCandidate(ctx, project, shared.RepositoryQuery{Candidate: &q})
	if err != nil {
		return snap, runtimeFailure.wrap(err)
	}
	if status == 413 {
		return snap, shared.CodedError{Status: 413, Code: "FEATURE_SOURCE_TOO_LARGE"}
	}
	if status == 409 {
		var e struct {
			shared.APIError
			Conflicts  []string `json:"conflicts"`
			Repository string   `json:"repository"`
			Target     string   `json:"target"`
		}
		if json.Unmarshal(data, &e) == nil && e.Code == "WORKTREE_MERGE_CONFLICT" {
			if e.Target != "" {
				snap.Repositories = []shared.FeatureTree{{Name: e.Repository, Target: e.Target}}
			}
			var paths []string
			for _, path := range e.Conflicts[:min(16, len(e.Conflicts))] {
				if shared.ValidProjectFile(path) {
					paths = append(paths, path)
				}
			}
			return snap, candidateConflict{shared.CodedError{Status: 409, Code: e.Code}, paths}
		}
	}
	if status != 200 || json.Unmarshal(data, &snap.FeatureCandidate) != nil || len(snap.Versions) != len(active) || len(snap.Repositories) == 0 || q.Source != (len(snap.Source) > 0) {
		return snap, featureError("FEATURE_CANDIDATE_UNAVAILABLE")
	}
	if len(q.Landed) == 0 {
		snap.Landed = nil
	}
	for name, branch := range q.Targets {
		if !slices.ContainsFunc(snap.Repositories, func(r shared.FeatureTree) bool {
			return r.Name == name && r.Branch == branch
		}) {
			return snap, featureError("FEATURE_CANDIDATE_UNAVAILABLE")
		}
	}
	for _, id := range active {
		if len(snap.Versions[id]) != 64 || len(snap.Inputs[id]) != 64 {
			return snap, featureError("FEATURE_CANDIDATE_UNAVAILABLE")
		}
	}
	if !q.Evidence || !validFeatureEvidence(snap.FeatureCandidate) {
		snap.Evidence = nil
	}
	return snap, nil
}

func (s *Server) readCandidate(ctx context.Context, project shared.Project, q shared.RepositoryQuery) (int, []byte, error) {
	var failure error
	if reader, ok := s.Runtime.(interface {
		BrowseProject(context.Context, string, shared.ProjectBrowseRequest) (int, []byte, error)
	}); ok {
		status, data, err := reader.BrowseProject(ctx, project.ID, shared.ProjectBrowseRequest{Action: "repository", Checkout: "main", Repositories: project.Repositories, Query: q})
		if err == nil && (status == 200 || status == 409 || status == 413) {
			return status, data, nil
		}
		failure = err
	}
	workers, err := s.Store.Workspaces(ctx)
	if err != nil {
		return 0, nil, err
	}
	for _, worker := range workers {
		if worker.ProjectID == project.ID && worker.ProjectWorktrees && !worker.Shared && worker.Ready {
			body, _ := json.Marshal(q)
			return s.Runtime.Agent(ctx, worker.ID, "POST", "/v1/worktrees/main/repository", body)
		}
	}
	return 0, nil, failure
}

func (s *Server) currentSnapshot(ctx context.Context, f store.Feature, source bool) (store.FeatureSnapshot, error) {
	current, err := s.featureSnapshot(ctx, f, shared.FeatureCandidateQuery{Source: source})
	if err != nil {
		return current, err
	}
	prior := f.Snapshot
	if prior == nil || prior.Brief != f.Brief || !maps.Equal(current.Attempts, prior.Attempts) {
		return current, featureError("FEATURE_CANDIDATE_STALE")
	}
	if maps.Equal(current.Versions, prior.Versions) && slices.EqualFunc(current.Repositories, prior.Repositories, func(now, saved shared.FeatureTree) bool {
		// Older candidates omit both fields. Their version hashes already
		// bind the branch ref and task commit for the default destination.
		if len(f.Targets) == 0 && saved.Branch == "" && saved.SourceHead == "" {
			now.Branch, now.SourceHead = "", ""
		}
		return now == saved
	}) {
		return current, nil
	}
	// A feature can land one task at a time. Keep the human observation
	// only if the remaining source inputs and the combined trees are identical
	// and every movement of Main is accounted for by one of those tasks.
	if f.Stage != "accepted" || len(current.Versions) >= len(prior.Versions) {
		return current, featureError("FEATURE_CANDIDATE_STALE")
	}
	var landed []shared.WorktreeApproval
	for id := range prior.Versions {
		if _, active := current.Versions[id]; active {
			if current.Inputs[id] != prior.Inputs[id] {
				return current, featureError("FEATURE_CANDIDATE_STALE")
			}
			continue
		}
		item, err := s.workRepository().Work(ctx, f.ProjectID, id)
		if err != nil || item.State != "completed" || item.Approval == nil || item.Approval.IntegratedAt == nil || item.Approval.Attempt != prior.Attempts[id] {
			return current, featureError("FEATURE_CANDIDATE_STALE")
		}
		landed = append(landed, *item.Approval)
	}
	if !matchingFeatureTrees(prior.Repositories, current.Repositories, landed) {
		return current, featureError("FEATURE_CANDIDATE_STALE")
	}
	return current, nil
}

// Validate the sequence in either integration order. An unrelated movement
// (even a commit that reverts another) needs a new candidate.
func matchingFeatureTrees(before, after []shared.FeatureTree, landed []shared.WorktreeApproval) bool {
	if len(before) != len(after) {
		return false
	}
	for i, tree := range before {
		if tree.Name != after[i].Name || tree.Branch != after[i].Branch || tree.Tree != after[i].Tree {
			return false
		}
		heads := map[string]string{}
		for _, approval := range landed {
			for _, row := range approval.Repositories {
				if row.Name != tree.Name || row.IntegratedHead == "" {
					continue
				}
				if row.ExpectedHead == "" || heads[row.ExpectedHead] != "" {
					return false
				}
				heads[row.ExpectedHead] = row.IntegratedHead
			}
		}
		head := tree.Target
		for len(heads) != 0 {
			next, ok := heads[head]
			if !ok {
				return false
			}
			delete(heads, head)
			head = next
		}
		if head != after[i].Target {
			return false
		}
	}
	return true
}

func (s *Server) featureSource(w http.ResponseWriter, r *http.Request) error {
	if _, ok := s.projectHumanActor(w, r); !ok {
		return nil
	}
	f, err := s.Store.Feature(r.Context(), r.PathValue("id"), r.PathValue("feature"))
	if err != nil {
		return workFailure.wrap(err)
	}
	if f.Snapshot == nil || r.PathValue("candidate") != strconv.Itoa(f.Snapshot.Number) {
		return featureError("FEATURE_CANDIDATE_STALE")
	}
	current, err := s.currentSnapshot(r.Context(), f, true)
	if err != nil {
		s.featureChecks.invalidate(f.ProjectID)
		return err
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="candidate-`+strconv.Itoa(f.Snapshot.Number)+`.zip"`)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(current.Source)
	return nil
}

// Only an explicit require_ci policy gates local decisions on linked checks.
// A requested feature test still binds all linked tasks to the tested trees.
// The worker checks the exact task revision and targets on both paths.
func (s *Server) checkFeatureReview(w http.ResponseWriter, r *http.Request, item shared.WorkItem, req shared.WorktreeReviewRequest) bool {
	ctx := r.Context()
	meta, err := s.Store.Project(ctx, item.ProjectID)
	if err != nil {
		storageFailure.write(w, err)
		return false
	}
	if meta.ReviewPolicy == "provider" {
		shared.Error(w, 409, "PROVIDER_REVIEW_REQUIRED")
		return false
	}
	f, err := s.Store.WorkFeature(ctx, item.ProjectID, item.ID)
	if errors.Is(err, store.ErrNotFound) {
		return true
	}
	if err != nil {
		storageFailure.write(w, err)
		return false
	}
	requireCI := meta.ReviewPolicy == "require_ci" && len(f.Reviews) > 0
	var current store.FeatureSnapshot
	if f.AllowsDirectReview() {
		if !requireCI {
			return true
		}
		// Direct review covers only this task. Unfinished siblings do not
		// need a combined feature test to verify this task's published head.
		f.WorkIDs = []string{item.ID}
		current, err = s.featureSnapshot(ctx, f, shared.FeatureCandidateQuery{})
	} else {
		if f.Stage != "accepted" || f.Snapshot == nil {
			shared.Error(w, 409, "FEATURE_TEST_REQUIRED")
			return false
		}
		if f.Reviewer != "" {
			if _, err := s.Store.MemberRole(ctx, item.ProjectID, f.Reviewer); err != nil {
				shared.Error(w, 409, "FEATURE_REVIEWER_REQUIRED")
				return false
			}
		}
		current, err = s.currentSnapshot(ctx, f, false)
	}
	if err != nil {
		s.featureChecks.invalidate(item.ProjectID)
		requestFailure.write(w, err)
		return false
	}
	if req.Version != current.Versions[item.ID] || req.Attempt != current.Attempts[item.ID] {
		s.featureChecks.invalidate(item.ProjectID)
		shared.Error(w, 409, "FEATURE_CANDIDATE_STALE")
		return false
	}
	if requireCI {
		if err := s.checkLinkedCI(ctx, f, current.Repositories); err != nil {
			requestFailure.write(w, err)
			return false
		}
	}
	return true
}

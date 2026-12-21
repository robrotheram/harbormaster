package api

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/shared"
)

type reviewProjectReader interface {
	BrowseProject(context.Context, string, shared.ProjectBrowseRequest) (int, []byte, error)
}

// reviewCapacity runs only after a personal agent hits a resource limit.
// Never expose another member's worker or let the requesting member select
// which worker stops. A readiness check inspects eligibility without running
// a project reader, saving worker state, or stopping compute.
func (s *Server) reviewCapacity(ctx context.Context, target shared.Workspace, release bool) bool {
	reader, ok := s.Runtime.(reviewProjectReader)
	if !ok || s.cfg.ProjectFiles == nil || s.cfg.SharedWorkspaceID != "" || target.Shared || !target.PersonalAgent() {
		return false
	}
	probe, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	project, err := s.Store.Project(probe, target.ProjectID)
	if err != nil {
		return false
	}
	candidates, err := s.workRepository().ReviewWorkers(probe, project.ID)
	if err != nil {
		return false
	}
	for _, candidate := range candidates {
		if probe.Err() != nil {
			return false
		}
		if candidate.WorkspaceID == target.ID {
			continue
		}
		// Starts and handoffs may already hold several worker and work keys.
		keys := []string{candidate.WorkspaceID}
		for _, item := range candidate.Reviews {
			keys = append(keys, "work:"+item.ID)
		}
		unlock := s.operations.TryLock(keys...)
		if unlock == nil {
			continue
		}
		ws, eligible := s.idleReviewAgent(probe, target, candidate)
		if !eligible {
			unlock()
			continue
		}
		if !release {
			unlock()
			return true
		}
		if !independentReviews(probe, reader, project, candidate.Reviews) {
			unlock()
			continue
		}
		defer unlock()
		// Capacity can return while the reader runs. Never stop an agent if
		// admission already fits. A raced retry still goes through the store.
		err := s.Store.CheckWorkspaceCapacity(probe, target, s.cfg.Limits)
		if err == nil {
			return true
		}
		if !errors.Is(err, shared.ErrQuotaExceeded) || probe.Err() != nil {
			return false
		}
		current, err := s.Store.ReviewAgentForCapacity(probe, target, ws.ID, s.cfg.Limits)
		if err != nil || current.QuotaOperation != ws.QuotaOperation {
			return false
		}
		if busy, err := s.workRepository().WorkspaceInUse(probe, ws.ID); err != nil || busy {
			return false
		}
		// Stop refreshes activity and uses the runtime's quiesce barrier.
		// Never issue a force stop or stop a second worker on failure.
		if err := s.Service.Stop(ctx, &ws); err != nil {
			return false
		}
		s.reportWrite("review_capacity", ws.ID, s.Store.SaveEvents(ctx, ws, []shared.ActivityEvent{{
			ID: shared.NewID("evt_"), At: s.now(), Source: "workspace",
			Kind: "workspace.review_released", Status: "STOPPED",
		}}))
		return true
	}
	return false
}

func (s *Server) idleReviewAgent(ctx context.Context, target shared.Workspace, hint orchestration.ReviewWorker) (shared.Workspace, bool) {
	ws, err := s.Store.ReviewAgentForCapacity(ctx, target, hint.WorkspaceID, s.cfg.Limits)
	if err != nil || ws.Shared || ws.ConsoleEnabled || ws.RetainedPreview != nil || ws.AgentKind != "codex" {
		return ws, false
	}
	repo := s.workRepository()
	if busy, err := repo.WorkspaceInUse(ctx, ws.ID); err != nil || busy {
		return ws, false
	}
	// READY excludes unknown observations, runs, terminals and background
	// services. A nil deadline also covers explicitly disabled idle stopping.
	if err := s.Service.Refresh(ctx, &ws); err != nil || ws.State != "READY" || !ws.Ready || !ws.ProjectWorktrees || ws.IdleStopAt == nil {
		return ws, false
	}
	// Another task may have finished between discovery and acquiring the
	// locks. Require an unchanged set of reviews before probing any checkout.
	current, err := repo.ReviewWorkers(ctx, target.ProjectID)
	if err != nil {
		return ws, false
	}
	i := slices.IndexFunc(current, func(group orchestration.ReviewWorker) bool { return group.WorkspaceID == ws.ID })
	if i < 0 || !slices.EqualFunc(current[i].Reviews, hint.Reviews, func(a, b shared.WorkItem) bool {
		return a.ProjectID == target.ProjectID && a.ID == b.ID && a.State == b.State && a.LatestAttemptID == b.LatestAttemptID
	}) {
		return ws, false
	}
	for _, item := range hint.Reviews {
		attempt, err := repo.Attempt(ctx, target.ProjectID, item.ID, item.LatestAttemptID)
		if err != nil || !attempt.ProjectSaved || attempt.WorkspaceID != ws.ID || attempt.State != "awaiting_review" {
			return ws, false
		}
	}
	return ws, true
}

func independentReviews(ctx context.Context, reader reviewProjectReader, project shared.Project, reviews []shared.WorkItem) bool {
	for _, item := range reviews {
		if ctx.Err() != nil || !independentReview(ctx, reader, project, item.ID) {
			return false
		}
	}
	return len(reviews) > 0
}

func independentReview(ctx context.Context, reader reviewProjectReader, project shared.Project, checkout string) bool {
	input := shared.ProjectBrowseRequest{
		Action: "repository", Checkout: checkout, Repositories: project.Repositories,
		Query: shared.RepositoryQuery{Review: &shared.WorktreeReviewRequest{Action: "approval-preview"}},
	}
	if !input.Valid() {
		return false
	}
	status, data, err := reader.BrowseProject(ctx, project.ID, input)
	var result shared.RepositoryView
	if err != nil || status != 200 || json.Unmarshal(data, &result) != nil || result.Review == nil {
		return false
	}
	version, err := hex.DecodeString(result.Review.Version)
	return err == nil && len(version) == 32
}

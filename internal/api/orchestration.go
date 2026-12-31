package api

import (
	"agent-workbench/internal/store"
	"context"
	"errors"
	"net/http"
	"time"

	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/shared"
)

func (s *Server) registerOrchestration(mux *shared.ManagementMux) {
	repo := s.workRepository()
	s.registerScheduleManagement(mux)
	shared.GetSchedules.Register(mux, handleRequest(s.getSchedules))
	shared.GetRuns.Register(mux, handleRequest(s.getRuns))
	shared.PostSchedules.Register(mux, handleRequest(s.postSchedules))
	for action, route := range map[string]shared.ManagementRoute{"enable": shared.PostScheduleEnable, "disable": shared.PostScheduleDisable, "run-now": shared.PostScheduleRunNow} {
		route.Register(mux, s.orchestrationAction(repo, action))
	}
}

func (s *Server) scheduler(repo orchestration.Repository) orchestration.Scheduler {
	return orchestration.Scheduler{AttemptChanged: s.attemptEvents.changed, ArchiveAttempt: s.archiveAttempt, SharedWorkspace: s.cfg.SharedWorkspaceID != "", Repository: repo, Workspaces: s.Store, Lifecycle: s.Service, Agent: s.Runtime, Now: s.now, Lock: s.operations.Lock, Cursor: &s.schedulerCursor, CanUseWorkspace: s.workspaceInProject, ProjectAvailable: func(ctx context.Context, project string) (bool, error) {
		_, err := s.Store.Project(ctx, project)
		if errors.Is(err, store.ErrNotFound) {
			return false, nil
		}
		return err == nil, err
	}}
}

func (s *Server) tickOrchestration(ctx context.Context) {
	service := s.scheduler(s.workRepository())
	if err := service.Tick(ctx); err != nil {
		s.reportWrite("scheduling", "", err)
	}
}

// The database holds the queue. A pending signal covers all submissions made
// before the next scan, and periodic ticks recover missed signals and retries.
func (s *Server) notifyWorkReady() {
	select {
	case s.workReady <- struct{}{}:
	default:
	}
}

func (s *Server) notifyAttemptReady(project string, a shared.WorkAttempt) {
	if !s.attemptEvents.schedule(attemptTarget{project: project, work: a.WorkItemID, id: a.ID}) {
		s.notifyWorkReady()
	}
}

func (s *Server) runOrchestration(ctx context.Context) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	repo := s.workRepository()
	service := s.scheduler(repo)
	tick := func() {
		tickCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		s.tickOrchestration(tickCtx)
	}
	tick()
	for ctx.Err() == nil {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			tick()
		case target := <-s.attemptEvents.ready:
			attemptCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
			s.reportWrite("work_attempt", target.id, repo.TickAttempt(attemptCtx, &service, target.project, target.work, target.id))
			cancel()
			s.attemptEvents.handled(target)
		case <-s.workReady:
			dispatchCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
			s.reportWrite("work_dispatch", "", repo.TickWork(dispatchCtx, &service))
			cancel()
		}
	}
}

func (s *Server) getSchedules(w http.ResponseWriter, r *http.Request) error {
	repo := s.workRepository()

	project, ok := s.ProjectForRequest(w, r, r.URL.Query().Get("project_id"))
	if !ok {
		return nil
	}
	items, err := repo.Schedules(r.Context(), project)
	if err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, map[string]any{"items": items})
	return nil
}

func (s *Server) getRuns(w http.ResponseWriter, r *http.Request) error {
	repo := s.workRepository()

	project, ok := s.ProjectForRequest(w, r, r.URL.Query().Get("project_id"))
	if !ok {
		return nil
	}
	items, err := repo.Runs(r.Context(), project)
	if err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, map[string]any{"items": items})
	return nil
}

func (s *Server) postSchedules(w http.ResponseWriter, r *http.Request) error {
	repo := s.workRepository()

	var input scheduleInput
	if !decodeRouteBody(w, r, &input) {
		return nil
	}
	if !s.AuthorizeProject(w, r, input.ProjectID) {
		return nil
	}
	if !input.valid() {
		return invalidRequest
	}
	unlock := s.operations.Lock("schedule-create:" + input.ProjectID)
	defer unlock()
	ws, err := s.Store.Workspace(r.Context(), input.WorkspaceID)
	if err != nil || !s.workspaceInProject(ws, input.ProjectID) || !privateChatTarget(principalFrom(r), ws) {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil
	}
	if ws.PersonalAgent() || (ws.AgentKind != "" && !shared.ValidAgentKind(ws.AgentKind)) {
		return invalidRequest
	}
	now := s.now()
	schedule := shared.Schedule{ID: shared.NewID("schedule_"), CreatorID: shared.WorkspaceQuotaUser(r.Context()), ProjectID: input.ProjectID, WorkspaceID: input.WorkspaceID, Name: input.Name, InstructionPath: input.InstructionPath, Provider: input.Provider, Enabled: true, RunAt: input.RunAt.UTC(), IntervalSeconds: input.Interval, NextRunAt: input.RunAt.UTC(), CreatedAt: now}
	stored, created, err := repo.CreateSchedule(r.Context(), schedule, input.Key)
	if errors.Is(err, orchestration.ErrConflict) {
		shared.Error(w, 409, "IDEMPOTENCY_CONFLICT")
		return nil
	}
	if err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, createStatus(created), stored)
	return nil
}

func (s *Server) orchestrationAction(repo orchestration.Repository, action string) http.HandlerFunc {
	return handleRequest(func(w http.ResponseWriter, r *http.Request) error {
		var input struct {
			Key string `json:"idempotency_key"`
		}
		if !decodeRouteBody(w, r, &input) {
			return nil
		}
		if !shared.ValidID(r.PathValue("id")) || !shared.ValidKey(input.Key) {
			return invalidRequest
		}
		unlock := s.operations.Lock("schedule:" + r.PathValue("id"))
		defer unlock()
		schedule, err := repo.Schedule(r.Context(), r.PathValue("id"))
		if err != nil || schedule.DeletedAt != nil {
			shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
			return nil
		}
		if !s.AuthorizeProject(w, r, schedule.ProjectID) {
			return nil
		}
		if action != "disable" {
			ws, err := s.Store.Workspace(r.Context(), schedule.WorkspaceID)
			if err != nil || !s.workspaceInProject(ws, schedule.ProjectID) || !privateChatTarget(principalFrom(r), ws) {
				shared.Error(w, 409, "SCHEDULE_WORKSPACE_UNAVAILABLE")
				return nil
			}
		}
		if action == "run-now" {
			run, err := repo.Enqueue(r.Context(), schedule, "manual:"+input.Key, s.now())
			if err != nil {
				return storageFailure.wrap(err)
			}
			shared.JSON(w, 202, run)
			return nil
		}
		wasEnabled := schedule.Enabled
		if action == "enable" && !schedule.Enabled {
			schedule.Enabled = true
			if schedule.NextRunAt.Before(s.now()) {
				schedule.NextRunAt = s.now()
			}
		}
		if action == "disable" {
			schedule.Enabled = false
		}
		if wasEnabled != schedule.Enabled {
			schedule.Revision++
		}
		if err := repo.SaveSchedule(r.Context(), schedule); err != nil {
			return storageFailure.wrap(err)
		}
		shared.JSON(w, 200, schedule)
		return nil

	})
}

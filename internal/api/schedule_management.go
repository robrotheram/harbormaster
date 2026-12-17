package api

import (
	"net/http"
	"strings"
	"time"

	"agent-workbench/internal/shared"
)

type scheduleInput struct {
	ProjectID       string    `json:"project_id"`
	WorkspaceID     string    `json:"workspace_id"`
	Name            string    `json:"name"`
	InstructionPath string    `json:"instruction_path"`
	Provider        string    `json:"provider"`
	RunAt           time.Time `json:"run_at"`
	Interval        int64     `json:"interval_seconds"`
	Revision        int       `json:"revision"`
	Key             string    `json:"idempotency_key"`
}

func (i *scheduleInput) valid() bool {
	i.Name = strings.TrimSpace(i.Name)
	if i.Provider == "" {
		i.Provider = "codex"
	}
	return shared.ValidID(i.WorkspaceID) && shared.ValidKey(i.Key) && i.Name != "" && len(i.Name) <= 80 && shared.ValidProjectFile(i.InstructionPath) && (i.Provider == "codex" || i.Provider == "hermes") && !i.RunAt.IsZero() && i.Interval >= 0 && (i.Interval == 0 || i.Interval >= 60) && i.Interval <= 31536000 && i.Revision >= 0
}

func (s *Server) registerScheduleManagement(mux *shared.ManagementMux) {
	shared.PostScheduleUpdate.Register(mux, handleRequest(s.postScheduleUpdate))
	shared.PostScheduleDelete.Register(mux, handleRequest(s.postScheduleDelete))
}

func (s *Server) postScheduleUpdate(w http.ResponseWriter, r *http.Request) error {
	repo := s.workRepository()

	var input scheduleInput
	if !decodeRouteBody(w, r, &input) {
		return nil
	}
	if !shared.ValidID(r.PathValue("id")) || !input.valid() {
		return invalidRequest
	}
	unlock := s.operations.Lock("schedule:" + r.PathValue("id"))
	defer unlock()
	current, err := repo.Schedule(r.Context(), r.PathValue("id"))
	if err != nil || current.DeletedAt != nil {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil
	}
	if !s.AuthorizeProject(w, r, current.ProjectID) {
		return nil
	}
	if input.ProjectID != current.ProjectID {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil
	}
	ws, err := s.Store.Workspace(r.Context(), input.WorkspaceID)
	if err != nil || !s.workspaceInProject(ws, current.ProjectID) {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil
	}
	if ws.PersonalAgent() {
		return invalidRequest
	}
	if input.Provider == "hermes" && ws.AgentKind != "hermes" {
		return invalidRequest
	}
	// Identical retries must not rewind a trigger already advanced by the scheduler.
	unchanged := current.Name == input.Name && current.WorkspaceID == input.WorkspaceID && current.InstructionPath == input.InstructionPath && current.Provider == input.Provider && current.RunAt.Equal(input.RunAt) && current.IntervalSeconds == input.Interval
	if unchanged {
		shared.JSON(w, 200, current)
		return nil
	}
	if current.Revision != input.Revision {
		shared.Error(w, 409, "SCHEDULE_REVISION_CONFLICT")
		return nil
	}
	active, err := repo.HasUnfinishedRuns(r.Context(), current.ID)
	if err != nil {
		return storageFailure.wrap(err)
	}
	if active {
		shared.Error(w, 409, "SCHEDULE_HAS_UNFINISHED_RUNS")
		return nil
	}
	if !current.RunAt.Equal(input.RunAt) || current.IntervalSeconds != input.Interval {
		current.NextRunAt = input.RunAt.UTC()
	}
	current.Name, current.WorkspaceID = input.Name, input.WorkspaceID
	current.InstructionPath, current.Provider = input.InstructionPath, input.Provider
	current.RunAt, current.IntervalSeconds = input.RunAt.UTC(), input.Interval
	current.Revision++
	if err := repo.SaveSchedule(r.Context(), current); err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, current)
	return nil
}

func (s *Server) postScheduleDelete(w http.ResponseWriter, r *http.Request) error {
	repo := s.workRepository()

	var input struct {
		Revision int    `json:"revision"`
		Key      string `json:"idempotency_key"`
	}
	if !decodeRouteBody(w, r, &input) {
		return nil
	}
	if !shared.ValidID(r.PathValue("id")) || !shared.ValidKey(input.Key) || input.Revision < 0 {
		return invalidRequest
	}
	unlock := s.operations.Lock("schedule:" + r.PathValue("id"))
	defer unlock()
	current, err := repo.Schedule(r.Context(), r.PathValue("id"))
	if err != nil {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil
	}
	if !s.AuthorizeProject(w, r, current.ProjectID) {
		return nil
	}
	if current.DeletedAt == nil {
		if current.Revision != input.Revision {
			shared.Error(w, 409, "SCHEDULE_REVISION_CONFLICT")
			return nil
		}
		if err := repo.DeleteSchedule(r.Context(), current, s.now()); err != nil {
			return storageFailure.wrap(err)
		}
	}
	shared.JSON(w, 200, map[string]bool{"deleted": true})
	return nil
}

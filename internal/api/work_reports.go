package api

import (
	"encoding/json"
	"net/http"

	"agent-workbench/internal/shared"
)

func (s *Server) registerWorkReports(mux *shared.ManagementMux) {
	shared.PostWorkItemReports.Register(mux, handleRequest(s.postWorkItemReports))
}

func (s *Server) postWorkItemReports(w http.ResponseWriter, r *http.Request) error {
	repo := s.workRepository()

	var in struct {
		ProjectID string `json:"project_id"`
		WorkerID  string `json:"worker_id"`
		shared.ReportWrite
	}
	if !decodeRouteBody(w, r, &in) || !s.AuthorizeProject(w, r, in.ProjectID) {
		return nil
	}
	id := r.PathValue("id")
	unlockWork := s.operations.Lock("work:" + id)
	defer unlockWork()
	if !s.authorizeWorkController(w, r, in.ProjectID, id, repo) {
		return nil
	}
	if !in.Valid() {
		shared.Error(w, 400, "INVALID_REPORT")
		return nil
	}
	ctx := r.Context()
	item, err := repo.Work(ctx, in.ProjectID, id)
	if err != nil {
		return workFailure.wrap(err)
	}
	if item.WorkspaceProfile() != shared.WorkKindDataScience || item.WorkspaceID != in.WorkerID {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil
	}
	ws, err := s.Store.Workspace(ctx, item.WorkspaceID)
	if err != nil || !s.workspaceInProject(ws, in.ProjectID) || !privateChatTarget(principalFrom(r), ws) {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil
	}
	unlockWorker := s.operations.Lock(ws.ID)
	defer unlockWorker()
	if err := s.Service.ObserveTask(ctx, &ws); err != nil {
		shared.Error(w, 503, "WORKSPACE_UNAVAILABLE")
		return nil
	}
	body, _ := json.Marshal(in.ReportWrite)
	status, reply, err := s.Runtime.Agent(ctx, ws.ID, "POST", item.CheckoutEndpoint("/v1/files/write-report"), body)
	if err == nil && status == 200 {
		shared.JSON(w, 200, map[string]string{"path": in.Path})
		return nil
	}
	var failure shared.APIError
	if err == nil && status == 409 && json.Unmarshal(reply, &failure) == nil {
		switch failure.Code {
		case "REPORT_CHANGED", "WORKSPACE_BUSY":
			shared.Error(w, 409, failure.Code)
			return nil
		}
	}
	shared.Error(w, 503, "REPORT_SAVE_FAILED")
	return nil
}

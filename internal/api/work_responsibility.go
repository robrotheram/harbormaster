package api

import (
	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/shared"

	"net/http"
)

func (s *Server) authorizeWorkController(w http.ResponseWriter, r *http.Request, project, id string, repo orchestration.Repository) bool {
	item, err := repo.Work(r.Context(), project, id)
	if err != nil {
		workFailure.write(w, err)
		return false
	}
	return s.checkWorkController(w, r, item)
}

func (s *Server) checkWorkController(w http.ResponseWriter, r *http.Request, item shared.WorkItem) bool {
	p := principalFrom(r)
	if workController(p, item) {
		return true
	}
	shared.Error(w, 403, "AGENT_CONTROLLER_REQUIRED")
	return false
}
func (s *Server) registerWorkResponsibility(mux *shared.ManagementMux) {
	shared.PostWorkItemResponsibility.Register(mux, handleRequest(s.postWorkItemResponsibility))
}

func workController(p principal, item shared.WorkItem) bool {
	return p.admin || item.ControllerID == p.human.ID
}

func (s *Server) postWorkItemResponsibility(w http.ResponseWriter, r *http.Request) error {
	repo := s.workRepository()

	var in struct {
		ProjectID          string `json:"project_id"`
		Controller         string `json:"controller_id"`
		Reviewer           string `json:"reviewer_id"`
		ExpectedController string `json:"expected_controller_id"`
		ExpectedReviewer   string `json:"expected_reviewer_id"`
		ExpectedAttempt    string `json:"expected_attempt_id"`
	}
	if !decodeRouteBody(w, r, &in) || !s.AuthorizeProject(w, r, in.ProjectID) {
		return nil
	}
	unlock := s.operations.Lock("work:" + r.PathValue("id"))
	defer unlock()
	item, err := repo.Work(r.Context(), in.ProjectID, r.PathValue("id"))
	if err != nil {
		return workFailure.wrap(err)
	}
	p := principalFrom(r)
	role, _ := s.Store.MemberRole(r.Context(), in.ProjectID, p.human.ID)
	if !p.admin && (p.human.ID == "" || (role != "admin" && item.ControllerID != "" && item.ControllerID != p.human.ID)) {
		shared.Error(w, 403, "CONTROLLER_OR_ADMIN_REQUIRED")
		return nil
	}
	if !p.admin && role != "admin" && item.ControllerID == "" && in.Controller != p.human.ID {
		shared.Error(w, 403, "CLAIM_CONTROL_FIRST")
		return nil
	}
	if item.ControllerID != in.ExpectedController || item.ReviewerID != in.ExpectedReviewer || item.LatestAttemptID != in.ExpectedAttempt {
		shared.Error(w, 409, "WORK_STATE_CONFLICT")
		return nil
	}
	if !p.admin && role != "admin" && item.ReviewerID != "" && in.Reviewer != item.ReviewerID {
		shared.Error(w, 403, "PROJECT_ADMIN_REQUIRED")
		return nil
	}
	switch item.State {
	case "draft", "planned", "in_progress", "awaiting_review", "completed", "closed", "changes_requested", "failed", "cancelled":
	default:
		shared.Error(w, 409, "STOP_RUN_BEFORE_HANDOFF")
		return nil
	}
	for _, id := range []string{in.Controller, in.Reviewer} {
		if id != "" {
			if _, err = s.Store.MemberRole(r.Context(), in.ProjectID, id); err != nil {
				shared.Error(w, 400, "ACTIVE_MEMBER_REQUIRED")
				return nil
			}
		}
	}
	if len(item.ControlHistory) >= 1000 {
		shared.Error(w, 409, "HANDOFF_HISTORY_LIMIT")
		return nil
	}
	previous := item
	if item.ControllerID != in.Controller {
		if item.State == "draft" && item.LatestAttemptID == "" && item.ChatOwnerID != "" && item.ChatOwnerID != in.Controller && len(item.SpecificationPath) > 0 {
			// A private, unsent draft cannot be assigned to a teammate as instructions.
			shared.Error(w, 409, "PRIVATE_INSTRUCTIONS_REQUIRED")
			return nil
		}
		item.ControlHistory = append(item.ControlHistory, shared.ControlHandoff{From: item.ControllerID, To: in.Controller, Actor: p.human.ID, At: s.now()})
	}
	if item.Approval != nil && item.Approval.IntegratedAt == nil && (item.ReviewerID != in.Reviewer || item.ControllerID != in.Controller) {
		item.Approval = nil
	}
	item.ControllerID = in.Controller
	item.ReviewerID = in.Reviewer
	item.UpdatedAt = s.now()
	if err = repo.ReplaceWork(r.Context(), previous, item); err != nil {
		return workFailure.wrap(err)
	}
	shared.JSON(w, 200, workForReader(p, item))
	return nil
}

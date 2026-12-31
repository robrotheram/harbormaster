package api

import (
	"net/http"

	"agent-workbench/internal/shared"
)

// Work is collaborative. A private request belongs to the person who sent it,
// even after the checkout and the responsibility to continue it change hands.
func chatActor(p principal) string {
	if p.human.ID != "" {
		return p.human.ID
	}
	if p.admin {
		return "operator"
	}
	return "project-credential"
}

func workChatOwner(p principal, item shared.WorkItem) bool {
	if item.ControllerID != "" {
		return item.ControllerID == p.human.ID
	}
	if item.ChatOwnerID != "" {
		return item.ChatOwnerID == chatActor(p)
	}
	return p.admin && p.human.ID == ""
}

func ownsSpecification(p principal, item shared.WorkItem) bool {
	if item.ChatOwnerID != "" {
		return item.ChatOwnerID == chatActor(p)
	}
	// A legacy specification from before a control transfer has no reliable
	// author. A team-authored board description can be used to start new work.
	return workChatOwner(p, item) && len(item.ControlHistory) == 0
}

func ownsAttempt(p principal, item shared.WorkItem, a shared.WorkAttempt) bool {
	if a.ChatOwnerID != "" {
		return a.ChatOwnerID == chatActor(p)
	}
	return len(item.ControlHistory) == 0 && workChatOwner(p, item)
}

func (s *Server) canReadWorkChat(r *http.Request, project string, attempt shared.WorkAttempt) bool {
	item, err := s.workRepository().Work(r.Context(), project, attempt.WorkItemID)
	return err == nil && item.ID == r.PathValue("id") && ownsAttempt(principalFrom(r), item, attempt)
}

// Starting a blank conversation must not create a placeholder for teammates.
// Work becomes shared when published on the board or when a run starts.
func (s *Server) visibleWork(r *http.Request, item shared.WorkItem) (bool, error) {
	if workChatOwner(principalFrom(r), item) || item.LatestAttemptID != "" || item.WorkspaceID == "" {
		return true, nil
	}
	return s.Store.HasBoardItem(r.Context(), item.ProjectID, item.ID)
}

// Apply this projection only to response copies, never to stored objects.
func workForReader(p principal, item shared.WorkItem) shared.WorkItem {
	item.ChatAccess = "outputs"
	if workChatOwner(p, item) {
		item.ChatAccess = "owner"
	} else {
		item.Archived = false
	}
	if item.ChatAccess != "owner" || !ownsSpecification(p, item) {
		item.SpecificationPath, item.SpecificationDigest = "", ""
	}
	item.ChatOwnerID = ""
	return item
}

func attemptForReader(p principal, item shared.WorkItem, a shared.WorkAttempt) shared.WorkAttempt {
	if ownsAttempt(p, item, a) {
		a.ChatAccess = "owner"
	} else {
		a.ChatAccess = "outputs"
		a.SpecificationPath, a.SpecificationDigest = "", ""
	}
	a.ChatOwnerID = ""
	a.ResumeTaskID = ""
	return a
}

func attemptsForReader(p principal, item shared.WorkItem, attempts []shared.WorkAttempt) {
	for i, a := range attempts {
		attempts[i] = attemptForReader(p, item, a)
	}
}

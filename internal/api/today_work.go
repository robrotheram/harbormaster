package api

import (
	"net/http"
	"strings"
	"time"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

// Keep private instructions, checkout paths and run details on the project
// pages. Opening the dashboard only reads saved metadata.
type dashboardChat struct {
	Pinned     bool `json:"pinned,omitempty"`
	HasRequest bool `json:"has_request,omitempty"`
}

type dashboardItem struct {
	Chat      *dashboardChat `json:"chat,omitempty"`
	ID        string         `json:"id"`
	ProjectID string         `json:"project_id"`
	Title     string         `json:"title,omitempty"`
	Number    int            `json:"number,omitempty"`
	State     string         `json:"state"`
	UpdatedAt time.Time      `json:"updated_at"`
	Profile   string         `json:"profile"`
	Target    string         `json:"target"`
	SpaceID   string         `json:"space_id,omitempty"`
	SpaceName string         `json:"space_name,omitempty"`
}

func (s *Server) todayWork(w http.ResponseWriter, r *http.Request) error {
	w.Header().Set("Cache-Control", "private, no-store")
	p := principalFrom(r)
	if p.subscriptionOwner() == "" {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil
	}
	if r.URL.RawQuery != "" {
		return invalidRequest
	}
	rows, err := s.Store.DashboardWork(r.Context(), chatActor(p), p.admin)
	if err != nil {
		return storageFailure.wrap(err)
	}
	items := []dashboardItem{}
	for _, row := range rows {
		if item, ok := personalItem(p, row); ok {
			items = append(items, item)
		}
	}
	design, err := s.Store.DashboardDesignThreads(r.Context(), chatActor(p), p.admin)
	if err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, map[string]any{"items": items, "design_threads": design})
	return nil
}

func personalItem(p principal, row store.TodayWork) (dashboardItem, bool) {
	w, b := row.Work, row.Board
	mine := workChatOwner(p, w)
	hasRequest := mine && w.SpecificationPath != "" && ownsSpecification(p, w)
	// Older board assignments can have an email without a member ID.
	assigned := row.Published && p.human.ID != "" && (b.OwnerID == p.human.ID ||
		(b.OwnerID == "" && p.human.Email != "" && strings.EqualFold(b.Owner, p.human.Email)))
	review := p.human.ID != "" && w.ReviewerID == p.human.ID && w.State == "awaiting_review" && w.LatestAttemptID != ""
	thread := mine && (w.WorkspaceID != "" || w.LatestAttemptID != "" || hasRequest)
	if b.Stage == "archived" || (mine && w.Archived) || (!thread && !assigned && !review) {
		return dashboardItem{}, false
	}
	item := dashboardItem{
		ID: w.ID, ProjectID: w.ProjectID, Title: b.Title, Number: b.Number,
		State: w.State, UpdatedAt: w.UpdatedAt, Profile: w.WorkspaceProfile(), Target: "task",
	}
	if thread {
		// An old run alone does not give the next controller a private
		// conversation. Match the project thread list after a handoff.
		if w.WorkspaceID != "" || hasRequest {
			item.Chat = &dashboardChat{Pinned: row.Pinned, HasRequest: hasRequest}
		}
		item.Target = "conversation"
		if shared.ValidWorkspaceProfile(w.Kind) {
			item.SpaceID, item.SpaceName = row.SpaceID, row.SpaceName
			if w.LatestAttemptID != "" || hasRequest {
				item.Target = "workspace"
			}
		}
	}
	if review {
		item.Target = "files"
		if w.FileSpace == "worktree" {
			item.Target = "review"
		}
	}
	return item, true
}

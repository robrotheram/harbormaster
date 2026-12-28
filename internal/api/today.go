package api

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"slices"

	assistant "agent-workbench/assistant/protocol"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

type todayAction = assistant.Action

func (s *Server) today(w http.ResponseWriter, r *http.Request) error {
	w.Header().Set("Cache-Control", "private, no-store")
	p := principalFrom(r)
	owner := p.subscriptionOwner()
	if owner == "" || s.cfg.Assistant == nil {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil
	}
	if r.URL.RawQuery != "" {
		return invalidRequest
	}
	var move *assistant.Move
	if r.Method == http.MethodPost {
		move = &assistant.Move{}
		if !decodeRouteBody(w, r, move) {
			return nil
		}
		m := move
		if m.Revision < 1 || len(m.ID) != 64 || m.Before != nil && (*m.Before == m.ID || len(*m.Before) != 64) {
			return invalidRequest
		}
	}
	return s.orderedToday(w, r, move, "")
}

func (s *Server) orderedToday(w http.ResponseWriter, r *http.Request, move *assistant.Move, binding string) error {
	p := principalFrom(r)
	req := assistant.Request{Owner: fmt.Sprintf("%x", sha256.Sum256([]byte(p.subscriptionOwner()))), Eligible: []string{}, Move: move}
	// Serialise snapshots per viewer so an older read cannot undo a later refresh.
	unlock := s.operations.Lock("today:" + req.Owner)
	defer unlock()
	projects, err := s.Store.Projects(r.Context())
	if err != nil {
		return storageUnavailable
	}
	actions := map[string]todayAction{}
	for _, project := range projects {
		if !p.admin {
			_, err = s.Store.MemberRole(r.Context(), project.ID, p.human.ID)
			if errors.Is(err, store.ErrNotFound) {
				continue
			}
			if err != nil {
				return storageUnavailable
			}
		}
		items, err := s.todayProject(r, project)
		if err != nil {
			return storageUnavailable
		}
		for _, a := range items {
			a.ProjectID, a.Project = project.ID, project.Name
			a.ID = fmt.Sprintf("%x", sha256.Sum256([]byte(project.ID+"\x00"+a.Work+"\x00"+a.Feature+"\x00"+a.Action)))
			actions[a.ID] = a
			req.Eligible = append(req.Eligible, a.ID)
		}
	}
	if m := req.Move; m != nil && (actions[m.ID].ID == "" || m.Before != nil && actions[*m.Before].ID == "") {
		return featureError("TODAY_CHANGED")
	}
	ordered, err := s.cfg.Assistant.Order(r.Context(), req)
	if errors.Is(err, assistant.ErrConflict) {
		return featureError("TODAY_CHANGED")
	}
	if err != nil {
		return shared.CodedError{Status: 503, Code: "TODAY_UNAVAILABLE"}
	}
	result := make([]todayAction, 0, len(actions))
	for _, id := range ordered.IDs {
		a, ok := actions[id]
		if !ok {
			return shared.CodedError{Status: 503, Code: "TODAY_UNAVAILABLE"}
		}
		result = append(result, a)
		delete(actions, id)
	}
	if binding != "" {
		shared.JSON(w, 200, assistant.MatrixResponse{Binding: binding, Items: result})
		return nil
	}
	shared.JSON(w, 200, map[string]any{"revision": ordered.Revision, "items": result})
	return nil
}

// Today reads saved project metadata only. Checking Git or starting a worker
// belongs to the project screen opened from an action.
func (s *Server) todayProject(r *http.Request, project shared.Project) ([]todayAction, error) {
	features, err := s.Store.Features(r.Context(), project.ID)
	if err != nil {
		return nil, err
	}
	rows, err := s.Store.TodayWork(r.Context(), project.ID)
	if err != nil {
		return nil, err
	}
	actor := principalFrom(r)
	viewer := actor.human.ID
	cards := map[string]boardCard{}
	for _, row := range rows {
		item := row.Work
		if !row.Published && item.WorkspaceID != "" && item.LatestAttemptID == "" && !workChatOwner(actor, item) {
			continue
		}
		cards[item.ID] = newBoardCard(row.Board, workForReader(actor, item))
	}
	var out []todayAction
	for _, f := range features {
		var tasks []boardCard
		for _, id := range f.WorkIDs {
			if c, ok := cards[id]; ok {
				tasks = append(tasks, c)
				delete(cards, id)
			}
		}
		if f.Stage == "verified" || f.Stage == "abandoned" {
			continue
		}
		status := s.featureChecks.todayStatus(f, tasks)
		provider := project.ReviewPolicy == "provider"
		reviewable := !provider && len(tasks) == len(f.WorkIDs) && (f.AllowsDirectReview() || f.Stage == "accepted" && status.Freshness == "")
		label := todayFeature(f, tasks, status, provider, viewer)
		for _, task := range tasks {
			if a, ok := todayTask(task, viewer, reviewable, todayApproved(task, f, status)); ok {
				out = append(out, a)
				if label == a.Action {
					label = ""
				}
			}
		}
		if label != "" {
			out = append(out, todayAction{Feature: f.ID, Title: f.Title, Action: label})
		}
	}
	for _, row := range rows {
		if task, ok := cards[row.Work.ID]; ok {
			if a, ok := todayTask(task, viewer, true, todayApproved(task, store.Feature{}, candidateStatus{})); ok {
				out = append(out, a)
			}
		}
	}
	return out, nil
}

func todayTask(c boardCard, viewer string, reviewable, approved bool) (todayAction, bool) {
	w := c.Work
	a := todayAction{Work: w.ID, Title: c.Title, Number: c.Number}
	if w.Archived || c.Stage == "archived" {
		return a, false
	}
	mine := w.ChatAccess == "owner"
	if w.State == "awaiting_review" && reviewable {
		if approved && mine {
			a.Action = "Integrate changes"
		}
		if !approved && (mine && w.ReviewerID == "" || viewer != "" && w.ReviewerID == viewer) {
			a.Action = "Review changes"
		}
		a.View = "files"
		if w.FileSpace == "worktree" {
			a.View = "review"
		}
	} else if mine {
		switch w.State {
		case "failed":
			a.Action = "Investigate failure"
		case "changes_requested":
			a.Action = "Address feedback"
		case "unknown":
			a.Action = "Check run"
		}
	}
	return a, a.Action != ""
}

func todayApproved(c boardCard, f store.Feature, status candidateStatus) bool {
	a := c.Work.Approval
	if a == nil || a.IntegratedAt != nil || a.Attempt != c.Work.LatestAttemptID {
		return false
	}
	if f.ID == "" || f.AllowsDirectReview() {
		return true
	}
	if f.Snapshot == nil {
		return false
	}
	versions := status.CurrentVersions
	if versions == nil {
		versions = f.Snapshot.Versions
	}
	return versions[c.ID] != "" && versions[c.ID] == a.Version
}

func todayFeature(f store.Feature, tasks []boardCard, status candidateStatus, provider bool, viewer string) string {
	if f.Stage == "draft" {
		return ""
	}
	owner := func(label string) string {
		if viewer == f.Owner {
			return label
		}
		return ""
	}
	if len(tasks) != len(f.WorkIDs) {
		return owner("Check linked tasks")
	}
	ready, integrated, needsTester := true, len(tasks) > 0, f.Reviewer == "" || f.Reviewer == f.Owner
	var waiting []boardCard
	for _, c := range tasks {
		w := c.Work
		if w.State == "changes_requested" {
			// The controller has a task action.
			return ""
		}
		if !f.TaskIntegrated(w) {
			integrated = false
			if w.ControllerID == f.Reviewer {
				needsTester = true
			}
		}
		if w.State == "awaiting_review" {
			waiting = append(waiting, c)
		} else if w.State != "completed" || w.Approval == nil || w.Approval.IntegratedAt == nil {
			ready = false
		}
	}
	switch status.Freshness {
	case "conflict":
		return owner("Resolve conflict")
	case "unavailable":
		return owner("Check candidate")
	case "stale":
		if ready {
			return owner("Refresh candidate")
		}
		return ""
	}
	if f.Risk != "local" && needsTester && (f.Stage == "building" || f.Stage == "changes_requested") {
		return owner("Choose tester")
	}
	switch f.Stage {
	case "testing":
		for _, svc := range f.ChangedServices {
			if !slices.Contains(f.Services, svc) {
				return owner("Review scope")
			}
		}
		if f.Reviewer != "" && f.Reviewer == viewer {
			return "Test the example"
		}
		if f.Reviewer == "" && f.Risk == "local" {
			return owner("Test the example")
		}
	case "changes_requested":
		for _, c := range waiting {
			if viewer != "" && c.Work.ControllerID == viewer {
				return "Address feedback"
			}
		}
		return owner("Address feedback")
	case "building", "accepted":
		if f.Stage == "building" && slices.ContainsFunc(tasks, func(c boardCard) bool { return c.Work.State == "closed" }) {
			return owner("Replan work")
		}
		if !ready && f.Stage == "building" {
			return ""
		}
		if f.Stage == "building" && (provider || !f.AllowsDirectReview()) {
			return owner("Check readiness")
		}
		if provider && len(waiting) > 0 {
			return owner("Check linked reviews")
		}
		if len(waiting) > 0 {
			return ""
		}
		if integrated {
			return owner("Confirm integration")
		}
		return owner("Check linked tasks")
	case "integrated":
		return owner("Record release")
	case "released":
		return owner("Verify release")
	}
	return ""
}

package api

import (
	"net/http"
	"strings"

	"agent-workbench/assistant/protocol"
	"agent-workbench/internal/shared"
)

// Match the board's visible cards. Only the public ticket description is
// available here, never worker instructions, chat text or file contents.
func (s *Server) matrixTasks(w http.ResponseWriter, r *http.Request, q protocol.MatrixRequest, binding string) error {
	ctx := r.Context()
	p := principalFrom(r)
	projects, err := s.Store.Projects(ctx)
	if err != nil {
		return storageUnavailable
	}
	out := protocol.MatrixResponse{Binding: binding}
	for _, project := range projects {
		if q.Project != "" && !strings.EqualFold(q.Project, project.Name) && q.Project != project.ID {
			continue
		}
		if s.authorizeProject(ctx, p, project.ID) != nil {
			continue
		}
		rows, err := s.Store.TodayWork(ctx, project.ID)
		if err != nil {
			return storageUnavailable
		}
		for _, row := range rows {
			item := row.Work
			if !row.Published && item.WorkspaceID != "" && item.LatestAttemptID == "" && !workChatOwner(p, item) {
				continue
			}
			card := row.Board.Effective(item)
			if card.Stage == "archived" || !matchesMatrixTask(q, card.Number, card.Stage, item.State) {
				continue
			}
			out.Total++
			if len(out.Tasks) >= 12 {
				continue
			}
			t := protocol.MatrixTask{ProjectID: project.ID, Project: project.Name, Number: card.Number, Title: card.Title, Stage: card.Stage, State: item.State}
			if card.Description != nil {
				text := []rune(strings.TrimSpace(*card.Description))
				if len(text) > 1200 {
					text = append(text[:1200], '…')
				}
				t.Description = string(text)
			}
			out.Tasks = append(out.Tasks, t)
		}
	}
	shared.JSON(w, 200, out)
	return nil
}

// Work state answers execution questions. Manual board placement alone
// does not establish that a run started, finished or is ready for review.
func matchesMatrixTask(q protocol.MatrixRequest, number int, stage, state string) bool {
	if q.Number > 0 {
		return number == q.Number
	}
	switch q.Filter {
	case "":
		return stage != "done"
	case "progress":
		return state == "running" || state == "in_progress"
	case "running":
		return state == "running"
	case "blocked":
		return state == "blocked"
	case "failed":
		return state == "failed"
	case "review":
		return state == "awaiting_review"
	case "done":
		return state == "completed" || state == "accepted" || state == "closed"
	case "planned":
		return state == "planned"
	default:
		return false
	}
}

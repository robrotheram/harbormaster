package api

import (
	"net/http"
	"regexp"
	"strings"
	"unicode/utf8"

	"agent-workbench/internal/shared"
)

var boardColor = regexp.MustCompile(`^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$`)

func (s *Server) saveDesignNote(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.projectHumanActor(w, r)
	if !ok {
		return
	}
	var in shared.BoardNoteEdit
	if !decodeRouteBody(w, r, &in) {
		return
	}
	if in.Text != nil {
		body := strings.TrimSpace(*in.Text)
		if utf8.RuneCountInString(body) > 600 || strings.ContainsRune(body, 0) {
			shared.Error(w, 400, "INVALID_BOARD_NOTE")
			return
		}
		in.Text = &body
	}
	if in.Color != nil {
		if !boardColor.MatchString(*in.Color) {
			shared.Error(w, 400, "INVALID_BOARD_NOTE")
			return
		}
		color := strings.ToLower(*in.Color)
		in.Color = &color
	}
	missingCreation := in.Version == 0 && (in.Point == nil || in.Text == nil || in.Remove)
	emptyEdit := !in.Remove && in.Text == nil && in.Point == nil && in.LabelPoint == nil && in.Color == nil
	if (in.DiagramID != "" && !shared.ValidID(in.DiagramID)) || !shared.ValidID(in.ID) || in.Version < 0 || missingCreation || emptyEdit || (in.Point != nil && !in.Point.Valid()) || (in.LabelPoint != nil && !in.LabelPoint.Valid()) {
		shared.Error(w, 400, "INVALID_BOARD_NOTE")
		return
	}
	project := r.PathValue("id")
	changed, err := s.Store.SaveDesignNote(r.Context(), project, actor, in)
	if err != nil {
		shared.Error(w, 503, "STORAGE_UNAVAILABLE")
		return
	}
	if !changed {
		shared.Error(w, 409, "BOARD_NOTE_CHANGED")
		return
	}
	s.designEvents.signal(project)
	shared.JSON(w, 200, map[string]int{"version": in.Version + 1})
}

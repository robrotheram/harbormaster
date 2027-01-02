package api

import (
	"errors"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func (s *Server) buildSpaces(w http.ResponseWriter, r *http.Request) error {
	actor, ok := s.projectHumanActor(w, r)
	if !ok {
		return nil
	}
	project := r.PathValue("id")
	p := principalFrom(r)
	owns := func(item shared.WorkItem) bool { return workChatOwner(p, item) }
	if r.Method == http.MethodGet {
		spaces, err := s.Store.BuildSpaces(r.Context(), project, actor, owns)
		if err != nil {
			return storageFailure.wrap(err)
		}
		shared.JSON(w, 200, map[string]any{"items": spaces})
		return nil
	}
	var in struct {
		ID   string `json:"id"`
		Name string `json:"name,omitempty"`
		Work string `json:"work,omitempty"`
	}
	if !decodeRouteBody(w, r, &in) {
		return nil
	}
	name := strings.TrimSpace(in.Name)
	if !shared.ValidID(in.ID) || (name == "" && (in.Work == "" || in.Name != "")) ||
		utf8.RuneCountInString(name) > 100 || strings.IndexFunc(name, unicode.IsControl) >= 0 ||
		(in.Work != "" && (!strings.HasPrefix(in.Work, "work_") || !shared.ValidID(in.Work))) {
		return invalidRequest
	}
	if in.Work != "" {
		unlock := s.operations.Lock("work:" + in.Work)
		defer unlock()
	}
	space, err := s.Store.SaveBuildSpace(r.Context(), project, actor, in.ID, name, in.Work, owns)
	if errors.Is(err, store.ErrBuildSpaceWorker) {
		return buildSpaceWorkerConflict
	}
	if errors.Is(err, store.ErrBuildSpaceConflict) {
		return shared.CodedError{Status: http.StatusConflict, Code: "BUILD_SPACE_CONFLICT"}
	}
	if err != nil {
		return workFailure.wrap(err)
	}
	shared.JSON(w, 200, space)
	return nil
}

var buildSpaceWorkerConflict = shared.CodedError{Status: http.StatusConflict, Code: "BUILD_SPACE_WORKER_CONFLICT"}

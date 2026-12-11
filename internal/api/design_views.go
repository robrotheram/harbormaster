package api

import (
	"errors"
	"net/http"
	"strings"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func (s *Server) saveNamedDiagram(w http.ResponseWriter, r *http.Request, revision int, id, title, source string) {
	id, err := s.Store.SaveDesignView(r.Context(), r.PathValue("id"), revision, id, strings.TrimSpace(title), source)
	s.designViewResult(w, r, revision, id, err)
}

func (s *Server) deleteDesignDiagram(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.projectHumanActor(w, r); !ok {
		return
	}
	var in struct {
		Revision *int   `json:"revision"`
		ID       string `json:"diagram_id"`
	}
	if !decodeRouteBody(w, r, &in) {
		return
	}
	// The reserved overview ID makes its deletion explicit even when the request is incomplete.
	if in.Revision == nil || *in.Revision < 0 || !shared.ValidID(in.ID) {
		requestFailure.write(w, invalidRequest)
		return
	}
	id := in.ID
	if id == "overview" {
		id = ""
	}
	err := s.Store.DeleteDesignView(r.Context(), r.PathValue("id"), *in.Revision, id)
	s.designViewResult(w, r, *in.Revision, id, err)
}

func (s *Server) designViewResult(w http.ResponseWriter, r *http.Request, revision int, id string, err error) {
	if errors.Is(err, store.ErrNotFound) {
		shared.Error(w, 409, "DESIGN_ROOM_CHANGED")
		return
	}
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	s.designEvents.signal(r.PathValue("id"))
	shared.JSON(w, 200, map[string]any{"revision": revision + 1, "diagram_id": id})
}

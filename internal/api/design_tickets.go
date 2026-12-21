package api

import (
	"errors"
	"net/http"
	"strings"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func (s *Server) readDesignTickets(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.designActor(w, r)
	if !ok {
		return
	}
	tickets, err := s.Store.OwnedDesignTickets(r.Context(), r.PathValue("id"), actor)
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	if tickets == nil {
		tickets = []store.DesignTicket{}
	}
	shared.JSON(w, 200, map[string]any{"items": tickets})
}

func (s *Server) createDesignTicket(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.designActor(w, r)
	if !ok {
		return
	}
	var in struct {
		ID      string `json:"id"`
		Version *int   `json:"version,omitempty"`
	}
	if !decodeRouteBody(w, r, &in) {
		return
	}
	if !shared.ValidID(in.ID) || in.Version != nil && *in.Version < 1 {
		requestFailure.write(w, invalidRequest)
		return
	}
	project := r.PathValue("id")
	id, err := s.Store.CreateOwnedDesignTicket(r.Context(), project, in.ID, actor, s.now(), in.Version)
	if errors.Is(err, store.ErrNotFound) {
		shared.Error(w, 409, "DESIGN_SUGGESTION_CHANGED")
		return
	}
	if err != nil {
		workFailure.write(w, err)
		return
	}
	s.designEvents.signal(project)
	shared.JSON(w, 200, map[string]string{"work_id": id})
}

func validReviewSection(section string) bool {
	return len(section) <= 512 && !strings.ContainsAny(section, "\n\r\x00")
}

func (s *Server) saveDesignProposal(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.designActor(w, r)
	if !ok {
		return
	}
	var in struct {
		ID          string `json:"id"`
		Title       string `json:"title"`
		Description string `json:"description"`
		Section     string `json:"section"`
		Version     *int   `json:"version"`
	}
	if !decodeRouteBody(w, r, &in) {
		return
	}
	in.Title, in.Description, in.Section = strings.TrimSpace(in.Title), strings.TrimSpace(in.Description), strings.TrimSpace(in.Section)
	if !shared.ValidID(in.ID) || in.Version == nil || *in.Version < 0 || in.Title == "" || len(in.Title) > 256 || strings.ContainsAny(in.Title, "\r\n\x00") || in.Description == "" || len(in.Description) > 12000 || strings.ContainsRune(in.Description, 0) || !validReviewSection(in.Section) {
		shared.Error(w, 400, "INVALID_DESIGN_PROPOSAL")
		return
	}
	project := r.PathValue("id")
	err := s.Store.SaveOwnedDesignProposal(r.Context(), project, actor, store.DesignTicket{ID: in.ID, Title: in.Title, Description: in.Description, Author: actor, Section: in.Section, Version: *in.Version})
	s.finishDesignReview(w, project, err)
}

func (s *Server) commentDesignTicket(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.designActor(w, r)
	if !ok {
		return
	}
	var in struct {
		ID        string `json:"id"`
		Thread    string `json:"thread_id,omitempty"`
		CommentID string `json:"comment_id"`
		Text      string `json:"text"`
	}
	if !decodeRouteBody(w, r, &in) {
		return
	}
	in.Text = strings.TrimSpace(in.Text)
	if !shared.ValidID(in.ID) || !shared.ValidID(in.CommentID) || in.Text == "" || len(in.Text) > 4000 || strings.ContainsRune(in.Text, 0) {
		shared.Error(w, 400, "INVALID_DESIGN_COMMENT")
		return
	}
	project := r.PathValue("id")
	thread, ok := s.designThread(w, r, actor, in.Thread, false)
	if !ok {
		return
	}
	err := s.Store.CommentDesignTicket(r.Context(), project, in.ID, store.DesignTicketComment{ID: in.CommentID, Author: actor, Text: in.Text}, thread)
	s.finishDesignReview(w, project, err)
}

func (s *Server) finishDesignReview(w http.ResponseWriter, project string, err error) {
	if errors.Is(err, store.ErrNotFound) {
		shared.Error(w, 409, "DESIGN_SUGGESTION_CHANGED")
		return
	}
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	s.designEvents.signal(project)
	shared.JSON(w, 200, map[string]bool{"saved": true})
}

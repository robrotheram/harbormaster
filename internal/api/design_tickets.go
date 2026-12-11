package api

import (
	"context"

	"errors"
	"net/http"
	"strings"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func (s *Server) readDesignTickets(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.projectHumanActor(w, r); !ok {
		return
	}
	tickets, err := s.Store.DesignTickets(r.Context(), r.PathValue("id"))
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	if tickets == nil {
		tickets = []store.DesignTicket{}
	}
	shared.JSON(w, 200, map[string]any{"items": tickets})
}

// Existing workers can return Markdown in proposal. Each heading starts one ticket.
const ticketInstructions = "Break the agreed design into one to six independently verifiable implementation tickets, in dependency order. Only include work grounded in the design. Give the detailed list in proposal as Markdown. For each ticket write a level-three heading (### followed by a short actionable title), then a description with scope and an observable acceptance criterion. Use no introductory or closing prose. If all work is already covered, return exactly 'No additional tickets.' Set diagram and source to null."

func parseDesignTickets(proposal string) ([]store.DesignTicket, bool) {
	proposal = strings.TrimSpace(strings.ReplaceAll(proposal, "\r\n", "\n"))
	if proposal == "No additional tickets." {
		return nil, true
	}
	if !strings.HasPrefix(proposal, "### ") || strings.ContainsAny(proposal, "\x00\r") {
		return nil, false
	}
	sections := strings.Split(strings.TrimPrefix(proposal, "### "), "\n### ")
	if len(sections) > 6 {
		return nil, false
	}
	var tickets []store.DesignTicket
	seen := map[string]bool{}
	for _, section := range sections {
		title, description, _ := strings.Cut(section, "\n")
		title, description = strings.TrimSpace(title), strings.TrimSpace(description)
		key := strings.ToLower(title)
		if title == "" || len(title) > 256 || description == "" || seen[key] {
			return nil, false
		}
		seen[key] = true
		tickets = append(tickets, store.DesignTicket{Title: title, Description: description})
	}
	return tickets, true
}

func (s *Server) suggestDesignTickets(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.projectHumanActor(w, r)
	if !ok {
		return
	}
	in, scene, ok := s.designAction(w, r, false)
	if !ok {
		return
	}
	hasDiagram := strings.TrimSpace(store.MermaidSource(in.room.Elements)) != ""
	for _, v := range in.room.Diagrams {
		if strings.TrimSpace(v.Source) != "" {
			hasDiagram = true
			break
		}
	}
	if strings.TrimSpace(in.room.Brief+in.room.Report) == "" && !hasDiagram {
		shared.Error(w, 400, "DESIGN_PLAN_REQUIRED")
		return
	}
	if in.Selection == nil && s.cfg.RequireAgentSelection {
		workFailure.write(w, agentSelectionRequired)
		return
	}
	section := strings.TrimSpace(in.Question)
	if !validReviewSection(section) {
		requestFailure.write(w, invalidRequest)
		return
	}
	in.Question = ticketInstructions
	if section != "" {
		in.Question += "\nFocus the suggestions on this section of the design: " + section
	}
	question, ok := s.prepareDesignQuestion(w, r, in, scene)
	if !ok {
		return
	}
	existing, err := s.Store.CoveredDesignTitles(r.Context(), in.room.Project, in.Thread, in.Revision+1)
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	var covered strings.Builder
	for _, title := range existing {
		if covered.Len() < 8000 {
			covered.WriteString("\n- " + title)
		}
	}
	if covered.Len() > 0 {
		question.Scene += "\n\nExisting proposals and project tickets. Suggest only uncovered work:" + covered.String()
	}
	s.requestDesignTickets(w, r, in, question, section, actor)
}

func (s *Server) createDesignTicket(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.projectHumanActor(w, r)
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
	id, err := s.Store.CreateDesignTicket(r.Context(), project, in.ID, actor, s.now(), in.Version)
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
	actor, ok := s.projectHumanActor(w, r)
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
	err := s.Store.SaveDesignProposal(r.Context(), project, store.DesignTicket{ID: in.ID, Title: in.Title, Description: in.Description, Author: actor, Section: in.Section, Version: *in.Version})
	s.finishDesignReview(w, project, err)
}

func (s *Server) commentDesignTicket(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.projectHumanActor(w, r)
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
	err := s.Store.CommentDesignTicket(r.Context(), project, in.ID, store.DesignTicketComment{ID: in.CommentID, Author: actor, Text: in.Text}, in.Thread)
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

func (s *Server) requestDesignTickets(w http.ResponseWriter, r *http.Request, in designAction, question shared.DesignQuestion, section, actor string) {
	ctx, cancel := context.WithTimeout(r.Context(), shared.DesignAnswerTimeout)
	defer cancel()
	var tickets []store.DesignTicket
	for attempt := 0; attempt < 2; attempt++ {
		reply, err := s.designReply(ctx, in.Workspace, question)
		if err != nil && !errors.Is(err, errDesignReply) {
			shared.WriteHTTPError(w, err, designUnavailable)
			return
		}
		if err == nil {
			var ok bool
			if tickets, ok = parseDesignTickets(reply.Proposal); ok {
				break
			}
		}
		if attempt == 1 {
			shared.Error(w, 502, "INVALID_TICKET_SUGGESTIONS")
			return
		}
		question.Question += "\nThe last response could not be read. Start proposal with '### ' and put each ticket description on the following lines."
	}
	for i := range tickets {
		tickets[i].Section = section
	}
	prompt := "Suggest tasks"
	if section != "" {
		prompt += " for " + section
	}
	added, err := s.Store.SaveDesignTickets(r.Context(), in.room.Project, in.Revision, actor, prompt, tickets, in.Thread)
	if errors.Is(err, store.ErrNotFound) {
		shared.Error(w, 409, "DESIGN_ROOM_CHANGED")
		return
	}
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	s.designEvents.signal(in.room.Project)
	shared.JSON(w, 200, map[string]int{"revision": in.Revision + 1, "added": added})
}

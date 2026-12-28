package api

import (
	"net/http"
	"strings"
	"time"

	"agent-workbench/assistant/protocol"
	"agent-workbench/internal/shared"
)

// A binding belongs to exactly one user, sender and room. Confirmations
// refer to the encrypted preview's event ID, never just the latest draft.
type matrixDraft struct {
	input                   shared.BoardCreate
	project, event, preview string
	revision                int64
	expires                 time.Time
}

func (s *Server) matrixTicket(w http.ResponseWriter, r *http.Request, q protocol.MatrixRequest, binding string) error {
	if !validQuestion(q) || len(q.ReplyTo) > 255 {
		return invalidRequest
	}
	ctx := r.Context()
	actor := principalFrom(r)
	reply := func(t protocol.MatrixTicket) error {
		shared.JSON(w, 200, protocol.MatrixResponse{Binding: binding, Ticket: &t})
		return nil
	}
	m := &s.matrixState
	now := s.now()
	m.Lock()
	for k, d := range m.drafts {
		if !now.Before(d.expires) || d.revision != q.Revision {
			delete(m.drafts, k)
		}
	}
	draft, found := m.drafts[binding]
	if q.Command == "draft" {
		delete(m.drafts, binding)
		m.Unlock()
		ticket, err := s.draftMatrixTicket(r, q, binding)
		if err != nil {
			return err
		}
		return reply(ticket)
	}
	if q.Command == "preview_sent" {
		if !found || q.Event != draft.event || q.Binding != binding ||
			!strings.HasPrefix(q.ReplyTo, "$") || q.ReplyTo == q.Event ||
			draft.preview != "" && draft.preview != q.ReplyTo {
			m.Unlock()
			return notFound
		}
		draft.preview = q.ReplyTo
		m.drafts[binding] = draft
		m.Unlock()
		return reply(protocol.MatrixTicket{Status: "ready"})
	}
	if !found || draft.preview == "" || draft.preview != q.ReplyTo || q.Event == draft.event || q.Event == draft.preview {
		m.Unlock()
		return reply(protocol.MatrixTicket{Status: "missing"})
	}
	delete(m.drafts, binding)
	m.Unlock()
	if q.Command == "cancel" {
		return reply(protocol.MatrixTicket{Status: "cancelled"})
	}
	if q.Command != "confirm" {
		return invalidRequest
	}
	if err := s.authorizeProject(ctx, actor, draft.input.ProjectID); err != nil {
		return err
	}
	card, _, err := s.createBoardCard(r, draft.input)
	if err != nil {
		return err
	}
	return reply(protocol.MatrixTicket{Status: "created", Project: draft.project, ProjectID: card.ProjectID, Work: card.ID, Number: card.Number, Title: card.Title})
}

func (s *Server) draftMatrixTicket(r *http.Request, q protocol.MatrixRequest, binding string) (protocol.MatrixTicket, error) {
	ctx, actor := r.Context(), principalFrom(r)
	m, now := &s.matrixState, s.now()
	title := strings.TrimSpace(q.Title)
	if title == "" || len(title) > 256 || strings.ContainsAny(title, "\r\n\x00") {
		return protocol.MatrixTicket{Status: "title_required"}, nil
	}
	projects, err := s.Store.Projects(ctx)
	if err != nil {
		return protocol.MatrixTicket{}, storageUnavailable
	}
	var matches []shared.Project
	for _, project := range projects {
		if q.Project != "" && !strings.EqualFold(project.Name, q.Project) && q.Project != project.ID {
			continue
		}
		if s.authorizeProject(ctx, actor, project.ID) == nil {
			matches = append(matches, project)
		}
	}
	if len(matches) != 1 {
		return protocol.MatrixTicket{Status: "project_required", Title: title}, nil
	}
	target := matches[0]
	input := shared.BoardCreate{ProjectID: target.ID, Title: title, Kind: "software", IdempotencyKey: "matrix-" + matrixDigest(q.Bot+"\x00"+q.Room+"\x00"+q.Event)}
	lower := strings.ToLower(title)
	switch {
	case strings.Contains(lower, "data science") || strings.Contains(lower, "dataset") || strings.Contains(lower, "data analysis"):
		input.Kind = shared.WorkKindDataScience
		if strings.Contains(lower, "report") {
			input.Description = "Document the data source and cleaning steps. Summarise the main findings with labelled charts, explain limitations and include a reproducible notebook or script."
		}
	case strings.Contains(lower, "research"):
		input.Kind = "research"
	}
	m.Lock()
	if m.drafts == nil {
		m.drafts = make(map[string]matrixDraft)
	}
	if len(m.drafts) >= 256 {
		m.Unlock()
		return protocol.MatrixTicket{}, storageUnavailable
	}
	m.drafts[binding] = matrixDraft{input: input, project: target.Name, event: q.Event, revision: q.Revision, expires: now.Add(10 * time.Minute)}
	m.Unlock()
	return protocol.MatrixTicket{Status: "draft", Project: target.Name, Title: title, Kind: input.Kind, Description: input.Description}, nil
}

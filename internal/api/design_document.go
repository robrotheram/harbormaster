package api

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

const documentInstructions = `Draft a standalone technical design document for engineering and operations reviewers. Return the complete Markdown document in proposal, beginning with a descriptive H1 title. Keep the draft within 6000 UTF-8 bytes. Write substantive sections covering purpose, users, goals and scope; architecture, dependencies and data flows; decisions, alternatives and rationale; security, access and sensitive data; failure modes, operations and recovery; rollout, rollback and verification; and unresolved risks and questions. Tailor the sections to the project. For verification, pair important design claims with a concrete check and the evidence reviewers would expect. Distinguish agreed decisions, proposed work and unknowns. Never invent approvals, implemented safeguards, test results, owners or evidence. Preserve existing document content and decisions when revising. Follow the team's requested focus. Use the brief, diagrams, discussion and existing document as source material. Do not add a compliance framework or a control checklist unless explicitly requested. Explain the actual design shown in the named views. Keep existing harbormaster-diagram fenced references in their sections when revising unless the team asks to move or remove them. Diagrams have their own pages. Only embed a new figure when requested. Place a fenced code block with language harbormaster-diagram at the requested position, using exactly one listed project/diagram reference as its entire body. Omit unavailable diagrams, placeholders and Mermaid source. Do not edit the board. Set source and diagram to null.`

// References point to published drawings, never to a private conversation.
func documentDiagrams(room store.DesignRoom) string {
	var refs strings.Builder
	add := func(id, title, source string) {
		if title == "" || strings.TrimSpace(source) == "" {
			return
		}
		line := "\n" + room.Project + "/" + id + " — " + title
		if refs.Len()+len(line) <= 4096 {
			refs.WriteString(line)
		}
	}
	add("overview", room.OverviewTitle, store.MermaidSource(room.Elements))
	for _, view := range room.Diagrams {
		add(view.ID, view.Title, view.Source)
	}
	if refs.Len() == 0 {
		return ""
	}
	return "\n\nAvailable diagram references" + refs.String()
}

func (s *Server) draftDesignDocument(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.designActor(w, r)
	if !ok {
		return
	}
	in, scene, ok := s.designAction(w, r, actor, false)
	if !ok {
		return
	}
	if in.Selection == nil && s.cfg.RequireAgentSelection {
		workFailure.write(w, agentSelectionRequired)
		return
	}
	if strings.TrimSpace(in.Question) == "" {
		if strings.TrimSpace(scene) == "" && len(in.room.Turns) == 0 {
			shared.Error(w, 400, "DESIGN_PLAN_REQUIRED")
			return
		}
		in.Question = "Draft the design document from our shared work."
	}
	q, ok := s.prepareDesignQuestion(w, r, &in, scene)
	if !ok {
		return
	}
	q.Scene = documentInstructions + documentDiagrams(in.room) + "\n\n" + q.Scene + "\n\nRequested focus: " + q.Question
	q.Question = "Write the complete technical design document. In proposal, return Markdown starting with a '# ' title, then '## ' sections. Aim for 450–600 words of detailed, project-specific prose. Return the document in proposal, keep brief to one sentence and leave follow_up empty. Address the team's requested focus."
	ctx, cancel := context.WithTimeout(r.Context(), shared.DesignAnswerTimeout)
	defer cancel()
	for attempt := 0; attempt < 2; attempt++ {
		reply, err := s.designReply(ctx, in.Workspace, q)
		if err != nil && !errors.Is(err, errDesignReply) {
			shared.WriteHTTPError(w, err, designUnavailable)
			return
		}
		markdown := strings.TrimSpace(reply.Proposal)
		if err == nil && strings.HasPrefix(markdown, "# ") && strings.Contains(markdown, "\n## ") {
			// Publishing is a separate, revision-checked human edit.
			shared.JSON(w, 200, map[string]any{"markdown": markdown, "base_revision": in.room.ReportRevision})
			return
		}
		q.Question += " The previous response could not be read. Put the document itself in proposal, without a preamble or code fence. Keep brief to a single sentence."
	}
	shared.Error(w, 502, "INVALID_DESIGN_DOCUMENT")
}

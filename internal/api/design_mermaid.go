package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"agent-workbench/internal/shared"
)

var designUnavailable = shared.CodedError{Status: http.StatusServiceUnavailable, Code: "DESIGN_ASSISTANT_UNAVAILABLE"}

var errDesignReply = errors.New("invalid design reply")

func (s *Server) designReply(ctx context.Context, worker string, question shared.DesignQuestion) (shared.DesignReply, error) {
	var reply shared.DesignReply
	body, err := json.Marshal(question)
	if err != nil {
		return reply, err
	}
	status, data, err := s.Runtime.Agent(ctx, worker, "POST", "/v1/design-question", body)
	if err == nil && status == http.StatusBadRequest {
		return reply, shared.CodedError{Status: http.StatusBadGateway, Code: "DESIGN_WORKER_REJECTED_REQUEST"}
	}
	if status == 502 {
		return reply, errDesignReply
	}
	if err != nil || status != 200 {
		return reply, errors.New("worker unavailable")
	}
	if json.Unmarshal(data, &reply) != nil || !reply.Valid() {
		return reply, errDesignReply
	}
	// Older workers preserve Markdown in proposal but do not forward new JSON fields.
	if reply.Source == nil {
		before, rest, fenced := strings.Cut(strings.ReplaceAll(reply.Proposal, "\r\n", "\n"), "```mermaid\n")
		if src, end, closed := strings.Cut(rest, "```"); fenced && closed && strings.TrimSpace(end) == "" {
			src = strings.TrimSpace(src)
			if !shared.ValidBoardSource(src) {
				return reply, errDesignReply
			}
			reply.Source, reply.Diagram = &src, nil
			reply.Proposal = strings.TrimSpace(before)
			if reply.Proposal == "" {
				reply.Proposal = "Updated the shared diagram."
			}
		}
	}
	return reply, nil
}

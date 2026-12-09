package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"

	"agent-workbench/internal/shared"
)

// This travels in the scene as well as the worker's normal instructions because
// running project workers can predate the Mermaid source response field.
const mermaidBoardGuidance = `Use the requested native Pele/Mermaid diagram type, even when the current board uses a different one. When no format is requested, choose the view that answers the design question without asking the team to pick. For example, use sequenceDiagram for the order of calls, erDiagram for data relationships, or a C4 container view for application boundaries. For an incremental edit, keep the current view. Keep the system and decisions from the board. When editing, return the complete document in source. If your schema uses diagram instead, set diagram to null and put the complete document in a final fenced mermaid block in proposal. A nodes/flows patch only represents a generic drawing.`

const c4BoardGuidance = `For C4 use Mermaid's C4 declarations. Pick the level requested:
- C4Context (level 1): people, the system in focus, and external systems. Keep internal services out of this view.
- C4Container (level 2): applications and data stores inside a System_Boundary. Use Container and ContainerDb with technologies and short responsibilities.
- C4Component (level 3): decompose one container. Put its Component declarations inside a Container_Boundary. Other containers, people and external dependencies belong outside it.
- C4Dynamic: show an ordered interaction. C4Deployment: place instances in Deployment_Node boundaries. For code (level 4), Pele has no C4Code directive; use a classDiagram for a requested code view and explain the representation.
For an unspecified C4 level, keep the current C4 level or choose the view that answers the question. A design already discussing applications and databases normally wants a container view. Start the source with the directive on its own line. Use stable aliases and Rel(from, to, "action", "technology") for relationships.`

// An unquoted requirement element type can be tokenized as a Mermaid keyword
// (for example, "test" is a valid verifymethod but a reserved element type).
var reservedElementType = regexp.MustCompile(`(?im)^[ \t]*type[ \t]*:[ \t]*(?:test|inspection|analysis|demonstration|low|medium|high)\b`)

var (
	c4Mention  = regexp.MustCompile(`(?i)\bC4(?:Context|Container|Component|Dynamic|Deployment|Code)?\b`)
	c4Elements = map[string]*regexp.Regexp{
		"C4Context":    regexp.MustCompile(`(?im)^\s*System(?:Db|Queue)?(?:_Ext)?\s*\(`),
		"C4Container":  regexp.MustCompile(`(?im)^\s*Container(?:Db|Queue)?(?:_Ext)?\s*\(`),
		"C4Component":  regexp.MustCompile(`(?im)^\s*Component(?:Db|Queue)?(?:_Ext)?\s*\(`),
		"C4Dynamic":    regexp.MustCompile(`(?im)^\s*(?:Bi)?Rel(?:_\w+)?\s*\(`),
		"C4Deployment": regexp.MustCompile(`(?im)^\s*(?:Deployment_Node|Node(?:_[LR])?)\s*\(`),
	}
)

// Read the diagram directive, skipping Mermaid metadata without interpreting labels or titles.
func mermaidDirective(source string) string {
	lines := strings.SplitSeq(strings.TrimSpace(strings.TrimPrefix(source, "\uFEFF")), "\n")
	first, metadata, directive := true, false, false
	for line := range lines {
		line = strings.TrimSpace(line)
		if line == "---" && (first || metadata) {
			metadata = !metadata
			first = false
			continue
		}
		first = false
		if !metadata && (directive || strings.HasPrefix(line, "%%{")) {
			directive = !strings.Contains(line, "}%%")
			continue
		}
		if !metadata && line != "" && !strings.HasPrefix(line, "%%") {
			header, _, _ := strings.Cut(line, ";")
			if words := strings.Fields(header); len(words) > 0 {
				return words[0]
			}
			return ""
		}
	}
	return ""
}

func matchesMermaidView(source, target string) bool {
	header := mermaidDirective(source)
	if target == "C4" || c4Elements[target] != nil {
		elements := c4Elements[header]
		return (target == "C4" || header == target) && elements != nil && elements.MatchString(source)
	}
	if f := boardFormats.byHeader[target]; f != nil && target == f.ID {
		return slices.Contains(f.Headers, header)
	}
	return target != "" && header == target
}

func mermaidCorrection(reply shared.DesignReply, target string, edit bool) string {
	if reply.Source == nil && reply.Diagram == nil && !edit {
		return ""
	}
	matched := false
	if reply.Source != nil {
		views, ok := splitDesignViews(*reply.Source)
		if !ok {
			return "Each new diagram needs a title on its %% New diagram: line and a complete Mermaid document beneath it."
		}
		for _, view := range views {
			if target != "" && matchesMermaidView(view.Source, target) {
				matched = true
			}
			if mermaidDirective(view.Source) == "requirementDiagram" && reservedElementType.MatchString(view.Source) {
				return `Quote the element type as a string (for example type: "test"). Keep verifymethod: test unquoted.`
			}
		}
	}
	if target != "" && !matched {
		return "Return a complete native " + target + " diagram using its Mermaid directive and native syntax. Follow the supplied example for that format."
	}
	if reply.Diagram != nil {
		return "Return the complete Mermaid document using the board format instructions, with diagram set to null."
	}
	return ""
}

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

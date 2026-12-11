package workspace

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"

	"agent-workbench/internal/shared"
)

// One inference request, without a tool list, agent process, or task checkout.
func (m *Manager) designQuestion(w http.ResponseWriter, r *http.Request) {
	var in shared.DesignQuestion
	if !shared.Decode(w, r, &in, 256<<10) {
		return
	}
	if strings.TrimSpace(in.Question) == "" || len(in.Question) > 4096 || len(in.Scene) > 76000 || len(in.History) > 12 {
		shared.Error(w, 400, "INVALID_REQUEST")
		return
	}
	provider, model := m.cfg.DefaultProvider, m.cfg.Model
	if provider == "codex" {
		model = m.cfg.CodexModel
	}
	if provider == "claude" {
		model = m.cfg.ClaudeModel
	}
	if in.Selection != nil {
		provider, model = in.Selection.Provider, in.Selection.Model
	}
	guidance := `Facilitate a design conversation at a shared whiteboard. Read the latest message, the actual drawing and the decisions already made. Speak to the people who will use or own the system. Respond in one or two short sentences unless they ask for a detailed explanation. Carry decisions, constraints and provisional engineering assumptions forward in the brief.

Ask at most one short question, in follow_up only. Choose a decision the team can answer from experience that would change the design: who does the work, what they need to see, or what happens next. For example, "Who decides when a visit needs a different carer?" An estimate or "I don't know" is enough to move on. Record a reasonable, reversible assumption in the brief. Don't keep narrowing the same estimate, quiz the team on load-test targets, or invent a question when the design can proceed. Go into implementation detail when the person asks for it.

Focus each diagram on one question. When the team needs multiple views, split distinct concerns into separate diagrams. For a system overview show the people, applications and stores on one meaningful path, usually 3–5 elements. For a workflow follow one event from its trigger to its outcome. Give each new shape one short name (usually 1–4 words) and each connection a short verb phrase. Draw the primary direction once. Add a return path only when it represents a separate action that matters to the current decision. Keep scale figures, field lists and caveats in the brief. If the team asks to zoom in, draw the relevant detail then. If they ask to simplify a drawing, reuse its elements and remove redundant connections within the requested scope.
Return exactly one JSON object, without Markdown fences, with these fields:
"proposal": a concise conversational response in Markdown;
"follow_up": one plain-language question, ideally under 15 words, or an empty string when no decision is needed;
"brief": a concise cumulative handoff covering agreed requirements, architecture decisions and open questions, including earlier turns;
"diagram": use null for discussion alone. To edit the whiteboard, return {"title":"...","nodes":[{"id":"...","label":"...","kind":"actor|service|store|external"}],"flows":[{"id":"...","from":"...","to":"...","label":"..."}],"remove":["..."]}. Include only the shapes and connections to create or change. Use the EXACT existing board element id to change a shape or arrow. For a bound label, use its containerId. Give additions unique short ids using letters, digits, hyphens or underscores. Flows can reference existing board shapes. Remove elements only when requested, including redundant connections when asked to simplify. Omit unaffected elements. Preserve hand-drawn notes. Keep follow-up questions in the conversation.`
	if strings.HasPrefix(in.Scene, "Shared board format: Mermaid.") {
		guidance = strings.Split(guidance, "Return exactly one JSON object")[0] + `Return JSON with proposal, follow_up, brief, and source. For discussion use source: null. For a board edit return the complete Mermaid source for the active diagram. When adding companion views, prefix each new document in source with a line beginning "%% New diagram: " and its title. Return only the new documents when the active diagram should stay as it is. The team can edit that same text. Use the native Pele/Mermaid notation the team requests, including when converting an existing diagram. When no format is named, choose the diagram type that best answers the question. Preserve the current type and level of detail for incremental edits. Preserve the design decisions and stable aliases where possible. Follow the board format guidance in shared_design. Never invent measurements. Keep the proposal conversational and put diagram syntax only in source.`
	}
	input, _ := json.Marshal(map[string]any{"prior_discussion": in.History, "shared_design": in.Scene, "latest_message": in.Question})
	prompt := string(input)
	path := "/v1/chat/completions"
	data := map[string]any{"model": model}
	switch provider {
	case "codex":
		path = "/codex/responses"
		data["instructions"] = guidance
		data["input"] = []map[string]any{{"role": "user", "content": []map[string]string{{"type": "input_text", "text": prompt}}}}
		if in.Selection != nil && in.Selection.ReasoningEffort != "" {
			data["reasoning"] = map[string]string{"effort": in.Selection.ReasoningEffort}
		}
		data["stream"] = true
		data["store"] = false
	case "claude":
		path = "/claude/v1/messages"
		data["system"] = guidance
		data["messages"] = []Message{{Role: "user", Content: prompt}}
		data["max_tokens"] = 3000
	case "":
		data["messages"] = []Message{{Role: "system", Content: guidance}, {Role: "user", Content: prompt}}
	default:
		shared.Error(w, 400, "INVALID_REQUEST")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), shared.DesignAnswerTimeout)
	defer cancel()
	body, _ := json.Marshal(data)
	req, err := http.NewRequestWithContext(ctx, "POST", strings.TrimRight(m.cfg.InferenceURL, "/")+path, bytes.NewReader(body))
	if err != nil {
		shared.Error(w, 503, "INFERENCE_UNAVAILABLE")
		return
	}
	req.Header.Set("Authorization", "Bearer "+m.cfg.Grants.Inference)
	req.Header.Set("Content-Type", "application/json")
	if provider == "claude" {
		req.Header.Set("Anthropic-Version", "2023-06-01")
		req.Header.Set("Anthropic-Beta", "oauth-2025-04-20")
	}
	if provider == "codex" {
		req.Header.Set("Accept", "text/event-stream")
	}
	resp, err := m.cfg.HTTP.Do(req)
	if err != nil {
		shared.Error(w, 503, "INFERENCE_UNAVAILABLE")
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		shared.Error(w, 503, "INFERENCE_REJECTED")
		return
	}
	reader := io.LimitReader(resp.Body, 1<<20)
	proposal := ""
	if provider == "codex" {
		scanner := bufio.NewScanner(reader)
		scanner.Buffer(make([]byte, 4096), 1<<20)
		var answer strings.Builder
		complete := false
		for scanner.Scan() {
			line, ok := strings.CutPrefix(scanner.Text(), "data:")
			if !ok {
				continue
			}
			var event struct{ Type, Delta string }
			if json.Unmarshal([]byte(line), &event) != nil {
				continue
			}
			if event.Type == "response.output_text.delta" {
				answer.WriteString(event.Delta)
			}
			if event.Type == "response.completed" {
				complete = true
				break
			}
		}
		if complete {
			proposal = answer.String()
		}
	} else {
		var out struct {
			Choices []struct{ Message Message }
			Content []struct{ Type, Text string }
		}
		if json.NewDecoder(reader).Decode(&out) == nil {
			if provider == "" && len(out.Choices) == 1 {
				proposal = out.Choices[0].Message.Content
			}
			if provider == "claude" {
				for _, c := range out.Content {
					if c.Type == "text" {
						proposal += c.Text
					}
				}
			}
		}
	}
	proposal = strings.TrimSpace(proposal)
	if strings.HasPrefix(proposal, "```") && strings.HasSuffix(proposal, "```") {
		_, proposal, _ = strings.Cut(proposal, "\n")
		proposal = strings.TrimSpace(strings.TrimSuffix(proposal, "```"))
	}
	var reply shared.DesignReply
	if len(proposal) > 24000 || json.Unmarshal([]byte(proposal), &reply) != nil || !reply.Valid() {
		shared.Error(w, 502, "INVALID_DESIGN_REPLY")
		return
	}
	shared.JSON(w, 200, reply)
}

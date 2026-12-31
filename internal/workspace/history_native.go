package workspace

import (
	"agent-workbench/internal/shared"
	"encoding/json"
	"strings"
)

func (m *Manager) captureHistoryLine(source, task string, b []byte) {
	if source != "codex" && source != "claude" {
		return
	}
	var frame struct {
		Type string `json:"type"`
		Item struct {
			ID        string          `json:"id"`
			Type      string          `json:"type"`
			Text      string          `json:"text"`
			Command   string          `json:"command"`
			Output    string          `json:"aggregated_output"`
			Name      string          `json:"tool"`
			Server    string          `json:"server"`
			Arguments json.RawMessage `json:"arguments"`
			Result    json.RawMessage `json:"result"`
			Error     json.RawMessage `json:"error"`
			Changes   json.RawMessage `json:"changes"`
			Status    string          `json:"status"`
		} `json:"item"`
		Usage struct {
			Input  int64 `json:"input_tokens"`
			Output int64 `json:"output_tokens"`
		} `json:"usage"`
	}
	if json.Unmarshal(b, &frame) != nil {
		return
	}
	if frame.Type == "turn.completed" {
		m.history(shared.HistoryRecord{EpisodeID: task, Source: source, Kind: "run.usage", InputTokens: frame.Usage.Input, OutputTokens: frame.Usage.Output, UsageScope: "turn"})
		return
	}
	if frame.Type != "item.started" && frame.Type != "item.completed" {
		return
	}
	v := frame.Item
	tool, server := "", ""
	input, output := "", ""
	switch v.Type {
	case "agent_message":
		if source == "codex" && frame.Type == "item.completed" && validT3HistoryID.MatchString(v.ID) && strings.TrimSpace(v.Text) != "" {
			m.clearPartial(task)
			m.history(shared.HistoryRecord{ID: stableHistoryID(task, "assistant.progress", v.ID), EpisodeID: task, Source: source, Kind: "assistant.progress", Role: "assistant", Content: v.Text})
		}
		return
	case "command_execution":
		tool = "terminal"
		input = v.Command
		output = v.Output
	case "file_change":
		tool = "file_change"
		output = string(v.Changes)
	case "mcp_tool_call":
		tool, server = v.Name, v.Server
		input = string(v.Arguments)
		output = string(v.Result)
		if output == "" || output == "null" {
			output = string(v.Error)
		}
	default:
		return
	}
	if input != "" {
		m.history(shared.HistoryRecord{ID: stableHistoryID(task, "tool.call", v.ID), EpisodeID: task, Source: source, Kind: "tool.call", Role: "assistant", Tool: tool, ToolServer: server, ToolCallID: v.ID, Content: input})
	}
	if frame.Type == "item.completed" {
		m.history(shared.HistoryRecord{ID: stableHistoryID(task, "tool.result", v.ID), EpisodeID: task, Source: source, Kind: "tool.result", Role: "tool", Tool: tool, ToolServer: server, ToolCallID: v.ID, Content: output, Status: strings.ToLower(v.Status)})
	}
}

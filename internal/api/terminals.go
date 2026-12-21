package api

import (
	"encoding/json"
	"net/http"
	"strings"

	"agent-workbench/internal/shared"
)

func (s *Server) registerTerminals(mux *shared.ManagementMux) {
	shared.PostWorkspaceTerminals.Register(mux, s.terminalRoute)
	shared.PostWorkspaceTerminalByAction.Register(mux, s.terminalRoute)
}

func (s *Server) terminalRoute(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.workspaceForAdmin(w, r)
	if !ok {
		return
	}
	path := "/v1/terminals"
	if id := r.PathValue("terminal"); id != "" {
		action := r.PathValue("action")
		if !shared.ValidID(id) || (action != "exchange" && action != "close") {
			requestFailure.write(w, invalidRequest)
			return
		}
		path += "/" + id + "/" + action
	}
	var in shared.TerminalInput
	if !decodeRouteBody(w, r, &in) {
		return
	}
	if in.Checkout != "" {
		if !shared.ValidID(in.Checkout) || !strings.HasPrefix(in.Checkout, "work_") {
			requestFailure.write(w, invalidRequest)
			return
		}
		// Recheck control on every exchange. Allow closing the shell even if
		// the work has since moved to someone else or resumed execution.
		if r.PathValue("action") != "close" {
			unlock := s.operations.Lock("work:" + in.Checkout)
			defer unlock()
			item, err := s.workRepository().Work(r.Context(), ws.ProjectID, in.Checkout)
			if err != nil || ws.Shared || !ws.ProjectWorktrees || item.FileSpace != "worktree" {
				shared.Error(w, 404, "WORKTREE_UNAVAILABLE")
				return
			}
			if !s.checkWorkController(w, r, item) {
				return
			}
			if shared.Active(item.State) || item.State == "dispatching" || item.State == "blocked" {
				shared.Error(w, 409, "WORKTREE_RUN_ACTIVE")
				return
			}
		}
	}
	body, _ := json.Marshal(in)
	// Never start compute as a side effect of opening or polling a terminal.
	if r.PathValue("terminal") == "" {
		observation, err := s.Runtime.Inspect(r.Context(), ws.ID)
		if err != nil || !observation.Ready {
			shared.Error(w, 409, "WORKSPACE_NOT_READY")
			return
		}
	}
	status, out, err := s.Runtime.Agent(r.Context(), ws.ID, "POST", path, body)
	if err != nil {
		shared.Error(w, 503, "TERMINAL_UNAVAILABLE")
		return
	}
	if status == 404 || status == 405 {
		shared.Error(w, 409, "TERMINAL_UNAVAILABLE")
		return
	}
	if status < 200 || status >= 300 {
		var failure shared.APIError
		_ = json.Unmarshal(out, &failure)
		switch failure.Code {
		case "INVALID_REQUEST", "WORKSPACE_STOPPING", "WORKTREE_UNAVAILABLE", "TERMINAL_EXPIRED", "TERMINAL_LIMIT", "TERMINAL_UNAVAILABLE":
			shared.Error(w, status, failure.Code)
		default:
			shared.Error(w, 503, "TERMINAL_UNAVAILABLE")
		}
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(out)
}

package api

import (
	"encoding/json"
	"io"
	"net/http"

	"agent-workbench/internal/shared"
)

func (s *Server) workspaceForAdmin(w http.ResponseWriter, r *http.Request) (shared.Workspace, bool) {
	ws, ok := s.workspace(w, r)
	if !ok {
		return ws, false
	}
	if ws.Shared {
		ok = s.admin(w, r)
	} else {
		ok = s.projectAdmin(w, r, ws.ProjectID)
	}
	if ok && !privateChatTarget(principalFrom(r), ws) {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return ws, false
	}
	if ok && r.URL.RawQuery != "" {
		requestFailure.write(w, invalidRequest)
		return ws, false
	}
	return ws, ok
}

func (s *Server) workerSetup(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.workspaceForAdmin(w, r)
	if !ok {
		return
	}
	var body []byte
	if r.Method == http.MethodPost {
		var err error
		body, err = io.ReadAll(http.MaxBytesReader(w, r.Body, shared.APIBodyLimit(r.Pattern)))
		if err != nil {
			requestFailure.write(w, invalidRequest)
			return
		}
	}
	observation, err := s.Runtime.Inspect(r.Context(), ws.ID)
	if err != nil || !observation.Ready {
		shared.Error(w, 409, "WORKSPACE_NOT_READY")
		return
	}
	status, out, err := s.Runtime.Agent(r.Context(), ws.ID, r.Method, "/v1/setup", body)
	if err != nil {
		shared.Error(w, 503, "SETUP_UNAVAILABLE")
		return
	}
	if status < 200 || status >= 300 {
		var failure shared.APIError
		_ = json.Unmarshal(out, &failure)
		switch failure.Code {
		case "INVALID_REQUEST", "WORKSPACE_STOPPING", "WORKSPACE_BUSY",
			"SETUP_BUSY", "SETUP_REVIEW_PENDING", "SETUP_UNAVAILABLE",
			"SETUP_UNSUPPORTED_CONFIG", "SETUP_CHECKOUT_CHANGED", "SETUP_SKILL_CONFLICT",
			"SETUP_DOWNLOAD_FAILED", "SETUP_NETWORK_BLOCKED", "SETUP_STORAGE_FAILED", "SETUP_INTERRUPTED":
			shared.Error(w, status, failure.Code)
		default:
			shared.Error(w, 503, "SETUP_UNAVAILABLE")
		}
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(out)
}

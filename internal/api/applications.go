package api

import (
	"agent-workbench/internal/shared"
	"encoding/json"
	"net/http"
)

func (s *Server) registerApplications(mux *shared.ManagementMux) {
	shared.WorkspaceApplicationProxyByServiceByPath.Register(mux, s.workspaceApplicationProxyByServiceByPath)
	shared.GetWorkspacePorts.Register(mux, handleRequest(s.getWorkspacePorts))
	for _, route := range []shared.ManagementRoute{shared.GetWorkspaceApplications, shared.PostWorkspaceApplications} {
		route.Register(mux, handleRequest(s.applicationsAction))
	}
}

func (s *Server) workspaceApplicationProxyByServiceByPath(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.workspace(w, r)
	if !ok {
		return
	}
	service := r.PathValue("service")
	if !shared.ValidID(service) {
		shared.Error(w, 404, "SERVICE_NOT_FOUND")
		return
	}
	s.Runtime.Application(w, r, ws.ID, service+"/"+r.PathValue("path"))
}

func (s *Server) getWorkspacePorts(w http.ResponseWriter, r *http.Request) error {
	ws, ok := s.workspace(w, r)
	if !ok {
		return nil
	}
	if err := s.Service.Refresh(r.Context(), &ws); err != nil {
		return runtimeFailure.wrap(err)
	}
	if !ws.Ready {
		shared.JSON(w, 200, map[string]any{"items": []any{}, "workspace_stopped": true})
		return nil
	}
	s.factoryForward(w, r, ws.ID, "/v1/ports", nil)
	return nil
}

func (s *Server) applicationsAction(w http.ResponseWriter, r *http.Request) error {
	ws, ok := s.workspace(w, r)
	if !ok {
		return nil
	}
	unlock := s.operations.Lock(ws.ID)
	defer unlock()
	var body []byte
	if r.Method == "POST" {
		// Starting an application can execute a command in the worker's home.
		if !privateChatTarget(principalFrom(r), ws) {
			return notFound
		}
		var in struct {
			Application shared.ApplicationConfig `json:"application"`
			Key         string                   `json:"idempotency_key"`
			TTL         int                      `json:"ttl_seconds"`
		}
		if !decodeRouteBody(w, r, &in) {
			return nil
		}
		if !in.Application.Valid() || !shared.ValidKey(in.Key) || in.TTL < 1 || in.TTL > 86400 {
			shared.Error(w, 400, "INVALID_APPLICATION")
			return nil
		}
		if err := s.Service.Start(r.Context(), &ws); err != nil {
			return runtimeFailure.wrap(err)
		}
		body, _ = json.Marshal(in)
	} else {
		if err := s.Service.Refresh(r.Context(), &ws); err != nil {
			return runtimeFailure.wrap(err)
		}
		if !ws.Ready {
			shared.JSON(w, 200, map[string]any{"items": []any{}, "workspace_stopped": true})
			return nil
		}
	}
	s.factoryForward(w, r, ws.ID, "/v1/services", body)
	return nil
}

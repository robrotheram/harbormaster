package api

import (
	"agent-workbench/internal/shared"
	"net/http"
)

func (s *Server) registerWorkspaceSettings(mux *shared.ManagementMux) {
	shared.PostWorkspaceUpdate.Register(mux, handleRequest(s.postWorkspaceUpdate))
	shared.PostWorkspaceUpdatePreference.Register(mux, handleRequest(s.postWorkspaceUpdatePreference))
	shared.PostWorkspaceSettings.Register(mux, handleRequest(s.postWorkspaceSettings))
}

func (s *Server) postWorkspaceUpdate(w http.ResponseWriter, r *http.Request) error {
	if !mutationKey(w, r) {
		return nil
	}
	unlock := s.operations.Lock(r.PathValue("id"))
	defer unlock()
	ws, ok := s.workspace(w, r)
	if !ok {
		return nil
	}
	if err := s.lifecycle().Update(r.Context(), &ws); err != nil {
		return runtimeFailure.wrap(err)
	}
	shared.JSON(w, 200, ws)
	return nil
}

func (s *Server) postWorkspaceUpdatePreference(w http.ResponseWriter, r *http.Request) error {
	var input struct {
		Enabled *bool `json:"enabled"`
	}
	if !decodeRouteBody(w, r, &input) {
		return nil
	}
	if input.Enabled == nil {
		return invalidRequest
	}
	unlock := s.operations.Lock(r.PathValue("id"))
	defer unlock()
	ws, ok := s.workspace(w, r)
	if !ok {
		return nil
	}
	if err := s.refresh(r.Context(), &ws); err != nil {
		return runtimeFailure.wrap(err)
	}
	if ws.Shared || ws.WorkerImage == nil {
		shared.Error(w, 409, "WORKER_UPDATE_UNAVAILABLE")
		return nil
	}
	ws.AutoUpdateImage = *input.Enabled
	if err := s.Store.Save(r.Context(), ws); err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, ws)
	return nil
}

func (s *Server) postWorkspaceSettings(w http.ResponseWriter, r *http.Request) error {
	var input struct {
		IdleTimeoutMinutes  *int                     `json:"idle_timeout_minutes"`
		Connections         *shared.ConnectionPolicy `json:"connections"`
		ConnectionProfileID *string                  `json:"connection_profile_id"`
	}
	if !decodeRouteBody(w, r, &input) {
		return nil
	}
	hasProfile := input.ConnectionProfileID != nil && *input.ConnectionProfileID != ""
	if input.IdleTimeoutMinutes == nil || (input.Connections == nil && !hasProfile) || (input.Connections != nil && !input.Connections.Valid()) || (*input.IdleTimeoutMinutes != 0 && (*input.IdleTimeoutMinutes < 5 || *input.IdleTimeoutMinutes > 1440)) {
		return invalidRequest
	}
	unlock := s.operations.Lock(r.PathValue("id"))
	defer unlock()
	ws, ok := s.workspace(w, r)
	if !ok {
		return nil
	}
	if !hasProfile && !s.admin(w, r) {
		return nil
	}
	if err := s.refresh(r.Context(), &ws); err != nil {
		return runtimeFailure.wrap(err)
	}
	previous := ws
	ws.IdleTimeoutMinutes = input.IdleTimeoutMinutes
	if hasProfile {
		ws.ConnectionProfileID = *input.ConnectionProfileID
		if err := s.resolveConnectionProfile(r.Context(), &ws); err != nil {
			shared.Error(w, 400, "INVALID_CONNECTION_PROFILE")
			return nil
		}
	} else {
		ws.ConnectionProfileID = ""
		ws.ConnectionProfileRevision = 0
		ws.Connections = input.Connections

	}
	if err := s.checkConnectionTransition(ws); err != nil {
		return runtimeFailure.wrap(err)
	}
	now := s.now()
	ws.LastOpenedAt = &now
	ws.UpdatedAt = now
	if ws.State != "STOPPED" {
		if err := s.lifecycle().ConfigureConnections(r.Context(), ws); err != nil {
			return runtimeFailure.wrap(err)
		}
	}
	if err := s.refresh(r.Context(), &ws); err != nil {
		_ = s.lifecycle().ConfigureConnections(r.Context(), previous)
		return runtimeFailure.wrap(err)
	}
	if err := s.Store.Save(r.Context(), ws); err != nil {
		if ws.State != "STOPPED" {
			_ = s.lifecycle().ConfigureConnections(r.Context(), previous)
		}
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, ws)
	return nil
}

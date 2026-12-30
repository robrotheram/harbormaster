package api

import (
	"agent-workbench/internal/lifecycle"
	"agent-workbench/internal/shared"
	"net/http"
)

func (s *Server) registerWorkspaceSettings(mux *shared.ManagementMux) {
	shared.PostWorkspaceUpdate.Register(mux, s.workspaceMutation(s.Service.Update))
	shared.PostWorkspaceUpdatePreference.Register(mux, handleRequest(s.postWorkspaceUpdatePreference))
	shared.PostWorkspaceSettings.Register(mux, handleRequest(s.postWorkspaceSettings))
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
	if err := s.Service.Refresh(r.Context(), &ws); err != nil {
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
		IdleTimeoutMinutes   *int                     `json:"idle_timeout_minutes"`
		Connections          *shared.ConnectionPolicy `json:"connections"`
		ConnectionProfileID  string                   `json:"connection_profile_id"`
		ConnectionProfileIDs []string                 `json:"connection_profile_ids"`
	}
	if !decodeRouteBody(w, r, &input) {
		return nil
	}
	ids, err := connectionProfileIDs(input.ConnectionProfileID, input.ConnectionProfileIDs)
	if err != nil {
		return err
	}
	hasProfile := len(ids) != 0
	if hasProfile == (input.Connections != nil) || (input.Connections != nil && !input.Connections.ValidProfile()) {
		return invalidRequest
	}
	if input.IdleTimeoutMinutes == nil || (*input.IdleTimeoutMinutes != 0 && (*input.IdleTimeoutMinutes < 5 || *input.IdleTimeoutMinutes > 1440)) {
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
	if err := s.Service.Refresh(r.Context(), &ws); err != nil {
		return runtimeFailure.wrap(err)
	}
	previous := ws
	ws.IdleTimeoutMinutes = input.IdleTimeoutMinutes
	if hasProfile {
		if err := s.selectConnectionProfiles(r.Context(), principalFrom(r), &ws, ids); err != nil {
			return runtimeFailure.wrap(err)
		}
	} else {
		ws.ConnectionProfileID = ""
		ws.ConnectionProfileRevision = 0
		ws.ConnectionProfileIDs, ws.ConnectionProfileRevisions = nil, nil
		ws.Connections = input.Connections
	}
	if err := lifecycle.CheckConnections(ws); err != nil {
		return runtimeFailure.wrap(err)
	}
	now := s.now()
	ws.LastOpenedAt = &now
	ws.UpdatedAt = now
	if ws.State != "STOPPED" {
		if err := s.Service.ConfigureConnections(r.Context(), ws); err != nil {
			return runtimeFailure.wrap(err)
		}
	}
	if err := s.Service.Refresh(r.Context(), &ws); err != nil {
		_ = s.Service.ConfigureConnections(r.Context(), previous)
		return runtimeFailure.wrap(err)
	}
	if err := s.Store.Save(r.Context(), ws); err != nil {
		if ws.State != "STOPPED" {
			_ = s.Service.ConfigureConnections(r.Context(), previous)
		}
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, ws)
	return nil
}

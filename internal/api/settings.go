package api

import (
	"agent-workbench/internal/shared"
	"net/http"
)

func (s *Server) registerWorkspaceSettings(mux *http.ServeMux) {
	mux.HandleFunc("POST /v1/workspaces/{id}/update", func(w http.ResponseWriter, r *http.Request) {
		if !mutationKey(w, r) {
			return
		}
		unlock := s.operations.Lock(r.PathValue("id"))
		defer unlock()
		ws, ok := s.workspace(w, r)
		if !ok {
			return
		}
		if err := s.lifecycle().Update(r.Context(), &ws); err != nil {
			apiError(w, err)
			return
		}
		shared.JSON(w, 200, ws)
	})
	mux.HandleFunc("POST /v1/workspaces/{id}/update-preference", func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Enabled *bool `json:"enabled"`
		}
		if !decodeRouteBody(w, r, &input) {
			return
		}
		if input.Enabled == nil {
			shared.Error(w, 400, "INVALID_REQUEST")
			return
		}
		unlock := s.operations.Lock(r.PathValue("id"))
		defer unlock()
		ws, ok := s.workspace(w, r)
		if !ok {
			return
		}
		if err := s.refresh(r.Context(), &ws); err != nil {
			apiError(w, err)
			return
		}
		if ws.Shared || ws.WorkerImage == nil {
			shared.Error(w, 409, "WORKER_UPDATE_UNAVAILABLE")
			return
		}
		ws.AutoUpdateImage = *input.Enabled
		if err := s.Store.Save(r.Context(), ws); err != nil {
			shared.Error(w, 503, "STORAGE_UNAVAILABLE")
			return
		}
		shared.JSON(w, 200, ws)
	})
	mux.HandleFunc("POST /v1/workspaces/{id}/settings", func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			IdleTimeoutMinutes  *int                     `json:"idle_timeout_minutes"`
			Connections         *shared.ConnectionPolicy `json:"connections"`
			ConnectionProfileID *string                  `json:"connection_profile_id"`
		}
		if !decodeRouteBody(w, r, &input) {
			return
		}
		hasProfile := input.ConnectionProfileID != nil && *input.ConnectionProfileID != ""
		if input.IdleTimeoutMinutes == nil || (input.Connections == nil && !hasProfile) || (input.Connections != nil && !input.Connections.Valid()) || (*input.IdleTimeoutMinutes != 0 && (*input.IdleTimeoutMinutes < 5 || *input.IdleTimeoutMinutes > 1440)) {
			shared.Error(w, 400, "INVALID_REQUEST")
			return
		}
		unlock := s.operations.Lock(r.PathValue("id"))
		defer unlock()
		ws, ok := s.workspace(w, r)
		if !ok {
			return
		}
		if !hasProfile && !s.admin(w, r) {
			return
		}
		if err := s.refresh(r.Context(), &ws); err != nil {
			apiError(w, err)
			return
		}
		previous := ws
		ws.IdleTimeoutMinutes = input.IdleTimeoutMinutes
		if hasProfile {
			ws.ConnectionProfileID = *input.ConnectionProfileID
			actor, _ := r.Context().Value(principalKey{}).(principal)
			if err := s.selectConnectionProfile(r.Context(), actor, &ws); err != nil {
				apiError(w, err)
				return
			}
		} else {
			ws.ConnectionProfileID = ""
			ws.ConnectionProfileRevision = 0
			ws.Connections = input.Connections

		}
		if err := s.checkConnectionTransition(ws); err != nil {
			apiError(w, err)
			return
		}
		now := s.now()
		ws.LastOpenedAt = &now
		ws.UpdatedAt = now
		if ws.State != "STOPPED" {
			if err := s.lifecycle().ConfigureConnections(r.Context(), ws); err != nil {
				apiError(w, err)
				return
			}
		}
		if err := s.refresh(r.Context(), &ws); err != nil {
			_ = s.lifecycle().ConfigureConnections(r.Context(), previous)
			apiError(w, err)
			return
		}
		if err := s.Store.Save(r.Context(), ws); err != nil {
			if ws.State != "STOPPED" {
				_ = s.lifecycle().ConfigureConnections(r.Context(), previous)
			}
			shared.Error(w, 503, "STORAGE_UNAVAILABLE")
			return
		}
		shared.JSON(w, 200, ws)
	})
}

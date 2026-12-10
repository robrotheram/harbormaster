package api

import (
	"agent-workbench/internal/shared"
	"net/http"
)

func (s *Server) registerDeletion(mux *shared.ManagementMux) {
	for kind, route := range map[string]shared.ManagementRoute{"workspaces": shared.PostWorkspaceDelete, "projects": shared.PostProjectDelete} {
		route.Register(mux, func(w http.ResponseWriter, r *http.Request) {
			if kind == "projects" {
				if !s.projectAdmin(w, r, r.PathValue("id")) {
					return
				}
			} else if !s.admin(w, r) {
				return
			}
			var in struct {
				Confirm string `json:"confirm_id"`
			}
			if !decodeRouteBody(w, r, &in) {
				return
			}
			id := r.PathValue("id")
			if !shared.ValidID(id) || in.Confirm != id {
				shared.Error(w, 400, "INVALID_REQUEST")
				return
			}
			s.createMu.Lock()
			defer s.createMu.Unlock()
			var targets []shared.Workspace
			project := ""
			if kind == "projects" {
				// Shared mode uses the default project as the runtime owner.
				if id == "default" && s.cfg.SharedWorkspaceID != "" {
					shared.Error(w, 409, "DEFAULT_PROJECT_DELETE_UNSUPPORTED")
					return
				}
				if !s.AuthorizeProject(w, r, id) {
					return
				}
				project = id
				unlockFiles := s.operations.Lock("project-files:" + project)
				defer unlockFiles()
				all, err := s.Store.Workspaces(r.Context())
				if err != nil {
					shared.Error(w, 503, "STORAGE_UNAVAILABLE")
					return
				}
				for _, ws := range all {
					if ws.ProjectID == id {
						targets = append(targets, ws)
					}
				}
			} else {
				ws, ok := s.workspace(w, r)
				if !ok {
					return
				}
				if s.sharedWorkspace(ws) {
					shared.Error(w, 409, "SHARED_WORKSPACE_ONLY")
					return
				}
				targets = append(targets, ws)
			}
			ids := []string{}
			for _, ws := range targets {
				ids = append(ids, ws.ID)
			}
			if project != "" && s.cfg.SharedWorkspaceID != "" {
				ids = append(ids, s.cfg.SharedWorkspaceID)
			}
			unlock := s.operations.Lock(ids...)
			defer unlock()
			// Shared execution survives project deletion, but must be known idle.
			// Holding its lifecycle lock also fences scheduler dispatch.
			if project != "" && s.cfg.SharedWorkspaceID != "" {
				ws, err := s.Store.Workspace(r.Context(), s.cfg.SharedWorkspaceID)
				if err != nil || s.lifecycle().Refresh(r.Context(), &ws) != nil || (ws.State != "STOPPED" && ws.State != "READY") {
					shared.Error(w, 409, "WORKSPACE_BUSY")
					return
				}
			}
			stop := s.stop
			if project != "" {
				stop = s.lifecycle().ForceStop
			}
			// Re-read under lifecycle locks. A failed stop keeps the project and workers visible.
			for i, old := range targets {
				ws, err := s.Store.Workspace(r.Context(), old.ID)
				if err != nil {
					shared.Error(w, 409, "WORKSPACE_CHANGED")
					return
				}
				if err = stop(r.Context(), &ws); err != nil {
					apiError(w, err)
					return
				}
				if ws.State != "STOPPED" {
					shared.Error(w, 409, "STOP_WORKSPACE_FIRST")
					return
				}
				targets[i] = ws
			}
			if err := s.Store.DeleteStopped(r.Context(), targets, project); err != nil {
				shared.Error(w, 503, "STORAGE_UNAVAILABLE")
				return
			}
			s.eventsMu.Lock()
			for _, ws := range targets {
				delete(s.eventCache, ws.ID)
			}
			s.eventsMu.Unlock()
			shared.JSON(w, 200, map[string]any{"id": id, "deleted": true, "private_disks": "retained"})
		})
	}
}

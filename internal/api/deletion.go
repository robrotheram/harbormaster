package api

import (
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"net/http"
)

func (s *Server) registerDeletion(mux *shared.ManagementMux) {
	for kind, route := range map[string]shared.ManagementRoute{"workspaces": shared.PostWorkspaceDelete, "projects": shared.PostProjectDelete} {
		route.Register(mux, s.deletionAction(kind))
	}
}

func (s *Server) deletionAction(kind string) http.HandlerFunc {
	return handleRequest(func(w http.ResponseWriter, r *http.Request) error {
		if kind == "projects" {
			if !s.projectAdmin(w, r, r.PathValue("id")) {
				return nil
			}
		} else if !s.admin(w, r) {
			return nil
		}
		var in struct {
			Confirm string `json:"confirm_id"`
		}
		if !decodeRouteBody(w, r, &in) {
			return nil
		}
		id := r.PathValue("id")
		if !shared.ValidID(id) || in.Confirm != id {
			return invalidRequest
		}
		s.createMu.Lock()
		defer s.createMu.Unlock()
		var targets []shared.Workspace
		project := ""
		if kind == "projects" {
			// Shared mode uses the default project as the runtime owner.
			if id == "default" && s.cfg.SharedWorkspaceID != "" {
				shared.Error(w, 409, "DEFAULT_PROJECT_DELETE_UNSUPPORTED")
				return nil
			}
			if !s.AuthorizeProject(w, r, id) {
				return nil
			}
			project = id
			r = r.WithContext(store.AllWorkspaceOwners(r.Context()))
			unlockFiles := s.operations.Lock("project-files:" + project)
			defer unlockFiles()
			all, err := s.Store.Workspaces(r.Context())
			if err != nil {
				return storageFailure.wrap(err)
			}
			for _, ws := range all {
				if ws.ProjectID == id {
					targets = append(targets, ws)
				}
			}
		} else {
			ws, ok := s.workspace(w, r)
			if !ok {
				return nil
			}
			if s.sharedWorkspace(ws) {
				shared.Error(w, 409, "SHARED_WORKSPACE_ONLY")
				return nil
			}
			targets = append(targets, ws)
		}
		return s.deleteStoppedWorkspaces(targets, project, r, w, id)

	})
}

func (s *Server) deleteStoppedWorkspaces(targets []shared.Workspace, project string, r *http.Request, w http.ResponseWriter, id string) error {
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
		if err != nil || s.Service.Refresh(r.Context(), &ws) != nil || (ws.State != "STOPPED" && ws.State != "READY") {
			shared.Error(w, 409, "WORKSPACE_BUSY")
			return nil
		}
	}
	stop := s.Service.Stop
	if project != "" {
		stop = s.Service.ForceStop
	}
	// Re-read under lifecycle locks. A failed stop keeps the project and workers visible.
	for i, old := range targets {
		ws, err := s.Store.Workspace(r.Context(), old.ID)
		if err != nil {
			shared.Error(w, 409, "WORKSPACE_CHANGED")
			return nil
		}
		if project == "" && ws.PersonalAgent() {
			if err := s.checkProjectAgentAvailable(r.Context(), ws); err != nil {
				return err
			}
		}
		if err = stop(r.Context(), &ws); err != nil {
			return runtimeFailure.wrap(err)
		}
		if ws.State != "STOPPED" {
			shared.Error(w, 409, "STOP_WORKSPACE_FIRST")
			return nil
		}
		targets[i] = ws
	}
	if err := s.Store.DeleteStopped(r.Context(), targets, project); err != nil {
		return storageFailure.wrap(err)
	}
	s.eventsMu.Lock()
	for _, ws := range targets {
		delete(s.eventCache, ws.ID)
	}
	s.eventsMu.Unlock()
	shared.JSON(w, 200, map[string]any{"id": id, "deleted": true, "private_disks": "retained"})
	return nil
}

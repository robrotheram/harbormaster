package api

import (
	"encoding/json"
	"net/http"

	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/shared"
)

func (s *Server) registerWorkFiles(mux *http.ServeMux, repo orchestration.Repository) {
	for _, method := range []string{http.MethodGet, http.MethodPost} {
		mux.HandleFunc(method+" /v1/work-items/{id}/files", func(w http.ResponseWriter, r *http.Request) {
			project, ok := s.ProjectForRequest(w, r, r.URL.Query().Get("project_id"))
			if !ok {
				return
			}
			if project == "" {
				shared.Error(w, 400, "PROJECT_REQUIRED")
				return
			}
			if s.cfg.SharedWorkspaceID != "" && !s.admin(w, r) {
				return
			}
			ctx := r.Context()
			item, err := repo.Work(ctx, project, r.PathValue("id"))
			if err != nil {
				workError(w, err)
				return
			}
			ws, err := s.Store.Workspace(ctx, item.WorkspaceID)
			if err != nil || !s.workspaceInProject(ws, project) {
				shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
				return
			}
			if ws.ProjectWorktrees && item.FileSpace == "" && !s.sharedWorkspace(ws) {
				// A new work item has no files until dispatch creates its worktree.
				// Historical attempts without a placement still use the private root.
				pending := item.LatestAttemptID == ""
				if !pending {
					a, err := repo.Attempt(ctx, project, item.ID, item.LatestAttemptID)
					if err != nil {
						workError(w, err)
						return
					}
					pending = a.FileSpace == "auto"
				}
				if pending {
					if method == http.MethodGet {
						shared.JSON(w, 200, shared.WorkspaceFiles{Paths: []string{}})
					} else {
						shared.Error(w, 404, "FILE_UNAVAILABLE")
					}
					return
				}
			}
			s.browseCheckout(w, r, ws, item.CheckoutEndpoint("/v1/files"))
		})
		mux.HandleFunc(method+" /v1/projects/{id}/checkouts/{checkout}/files", func(w http.ResponseWriter, r *http.Request) {
			if _, ok := s.projectHumanActor(w, r); !ok {
				return
			}
			project, id := r.PathValue("id"), r.PathValue("checkout")
			if s.cfg.SharedWorkspaceID != "" || !shared.ValidID(id) {
				shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
				return
			}
			if id != "main" {
				item, err := repo.Work(r.Context(), project, id)
				if err != nil {
					workError(w, err)
					return
				}
				if item.FileSpace != "worktree" {
					shared.Error(w, 404, "WORKTREE_UNAVAILABLE")
					return
				}
			}
			items, err := s.Store.Workspaces(r.Context())
			if err != nil {
				shared.Error(w, 503, "STORAGE_UNAVAILABLE")
				return
			}
			var worker *shared.Workspace
			for i := range items {
				ws := &items[i]
				if ws.ProjectID != project || ws.Shared || !ws.ProjectWorktrees {
					continue
				}
				if worker == nil || ws.Ready {
					worker = ws
				}
				if ws.Ready {
					break
				}
			}
			if worker == nil {
				shared.Error(w, 503, "WORKTREE_UNAVAILABLE")
				return
			}
			s.browseCheckout(w, r, *worker, "/v1/worktrees/"+id+"/files")
		})
	}
}

func (s *Server) browseCheckout(w http.ResponseWriter, r *http.Request, ws shared.Workspace, endpoint string) {
	ctx := r.Context()
	method := r.Method
	var input struct {
		Path string `json:"path"`
	}
	var body []byte
	if method == http.MethodPost {
		if !decodeRouteBody(w, r, &input) {
			return
		}
		if !shared.ValidProjectFile(input.Path) {
			shared.Error(w, 400, "INVALID_PROJECT_FILE")
			return
		}
		endpoint += "/inspect"
		body, _ = json.Marshal(input)
	}

	unlock := s.operations.Lock(ws.ID)
	defer unlock()
	if err := s.lifecycle().ObserveTask(ctx, &ws); err != nil {
		shared.Error(w, 503, "WORKSPACE_UNAVAILABLE")
		return
	}
	status, data, err := s.Runtime.Agent(ctx, ws.ID, method, endpoint, body)
	if method == http.MethodGet {
		var files shared.WorkspaceFiles
		if err != nil || status != 200 || json.Unmarshal(data, &files) != nil || files.Paths == nil {
			shared.Error(w, 503, "WORKSPACE_FILES_UNAVAILABLE")
			return
		}
		shared.JSON(w, 200, files)
		return
	}
	var file shared.FileHandoff
	switch {
	case err != nil:
		shared.Error(w, 503, "WORKSPACE_UNAVAILABLE")
	case status == 413:
		shared.Error(w, status, "WORKSPACE_FILE_TOO_LARGE")
	case status == 400 || status == 404:
		shared.Error(w, status, "FILE_UNAVAILABLE")
	case status != 200 || json.Unmarshal(data, &file) != nil || file.Path != input.Path || len(file.Content) > shared.HandoffLimit:
		shared.Error(w, 503, "FILE_UNAVAILABLE")
	default:
		shared.JSON(w, 200, file)
	}
}

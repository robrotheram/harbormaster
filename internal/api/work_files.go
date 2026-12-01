package api

import (
	"context"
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
			in := shared.ProjectBrowseRequest{Action: "list"}
			if method == http.MethodPost {
				var file struct {
					Path string `json:"path"`
				}
				if !decodeRouteBody(w, r, &file) {
					return
				}
				in.Action = "inspect"
				in.Path = file.Path
			}
			s.projectCheckout(w, r, repo, in)
		})
	}
	mux.HandleFunc("POST /v1/projects/{id}/checkouts/{checkout}/repository", func(w http.ResponseWriter, r *http.Request) {
		var query shared.RepositoryQuery
		if !decodeRouteBody(w, r, &query) {
			return
		}
		if !query.Valid() {
			shared.Error(w, 400, "INVALID_REQUEST")
			return
		}
		if query.Remote != nil && !s.projectAdmin(w, r, r.PathValue("id")) {
			return
		}
		s.projectCheckout(w, r, repo, shared.ProjectBrowseRequest{Action: "repository", Query: query})
	})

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
	case status != 200 || json.Unmarshal(data, &file) != nil || file.Path != input.Path || len(file.Content) > shared.FileReviewLimit:
		shared.Error(w, 503, "FILE_UNAVAILABLE")
	default:
		shared.JSON(w, 200, file)
	}
}

func (s *Server) projectCheckout(w http.ResponseWriter, r *http.Request, repo orchestration.Repository, in shared.ProjectBrowseRequest) {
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
	meta, err := s.Store.Project(r.Context(), project)
	if err != nil {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return
	}
	in.Checkout = id
	in.Repositories = meta.Repositories
	if !in.Valid() {
		shared.Error(w, 400, "INVALID_REQUEST")
		return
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
	var status int
	var data []byte
	// Prefer the current project reader for graph metadata even when an older worker is running.
	graph := in.Action == "repository" && r.URL.Query().Get("view") == "graph" && in.Query.Remote == nil && in.Query.Commit == "" && !in.Query.Files
	triedReader := worker == nil || !worker.Ready || graph
	if triedReader && !in.Query.Compare && s.tryProjectReader(w, r, project, in, worker != nil) {
		return
	}
	if worker == nil && in.Query.Compare {
		shared.Error(w, 409, "REMOTE_CHECK_REQUIRES_WORKER")
		return
	}
	if worker == nil {
		shared.Error(w, 503, "WORKTREE_UNAVAILABLE")
		return
	}
	unlock := s.operations.Lock(worker.ID)
	defer unlock()
	if err := s.lifecycle().ObserveTask(r.Context(), worker); err != nil {
		shared.Error(w, 503, "WORKSPACE_UNAVAILABLE")
		return
	}
	method := "POST"
	path := "/v1/worktrees/" + id + "/"
	var body []byte
	switch in.Action {
	case "repository":
		path += "repository"
		body, _ = json.Marshal(in.Query)
	case "list":
		method = "GET"
		path += "files"
	case "inspect":
		path += "files/inspect"
		body, _ = json.Marshal(map[string]string{"path": in.Path})
	}
	status, data, err = s.Runtime.Agent(r.Context(), worker.ID, method, path, body)
	if err != nil || status != 200 {
		switch status {
		case 409:
			var problem shared.APIError
			if json.Unmarshal(data, &problem) == nil && (problem.Code == "REPOSITORY_CLONE_FAILED" || problem.Code == "REPOSITORY_CLONE_REQUIRES_WORKER") {
				shared.Error(w, status, problem.Code)
				return
			}
			if in.Query.Compare {
				shared.Error(w, 409, "REMOTE_CHECK_FAILED")
			} else {
				shared.Error(w, 409, "REPOSITORY_VIEW_UNAVAILABLE")
			}
		case 413:
			// A running worker may still use the old 1 MiB inspection limit.
			if in.Action == "inspect" && !triedReader && s.tryProjectReader(w, r, project, in, true) {
				return
			}
			shared.Error(w, 413, "WORKSPACE_FILE_TOO_LARGE")
		case 404:
			shared.Error(w, 404, "FILE_UNAVAILABLE")
		default:
			shared.Error(w, 503, "REPOSITORY_VIEW_UNAVAILABLE")
		}
		return
	}
	writeProjectCheckout(w, in, data)
}

func (s *Server) tryProjectReader(w http.ResponseWriter, r *http.Request, project string, in shared.ProjectBrowseRequest, hasWorker bool) bool {
	reader, ok := s.Runtime.(interface {
		BrowseProject(context.Context, string, shared.ProjectBrowseRequest) (int, []byte, error)
	})
	if !ok {
		return false
	}
	status, data, err := reader.BrowseProject(r.Context(), project, in)
	if err != nil {
		return false
	}
	switch status {
	case 200:
		writeProjectCheckout(w, in, data)
		return true
	case 413:
		shared.Error(w, status, "WORKSPACE_FILE_TOO_LARGE")
		return true
	case 404, 409:
		var problem shared.APIError
		if json.Unmarshal(data, &problem) == nil &&
			(status == 404 && problem.Code == "FILE_UNAVAILABLE" ||
				status == 409 && !hasWorker && problem.Code == "REPOSITORY_CLONE_REQUIRES_WORKER") {
			shared.Error(w, status, problem.Code)
			return true
		}
	}
	return false
}

func writeProjectCheckout(w http.ResponseWriter, in shared.ProjectBrowseRequest, data []byte) {
	switch in.Action {
	case "repository":
		var result shared.RepositoryView
		if json.Unmarshal(data, &result) == nil {
			shared.JSON(w, 200, result)
			return
		}
	case "list":
		var files shared.WorkspaceFiles
		if json.Unmarshal(data, &files) == nil && files.Paths != nil {
			shared.JSON(w, 200, files)
			return
		}
	case "inspect":
		var file shared.FileHandoff
		if json.Unmarshal(data, &file) == nil && file.Path == in.Path && len(file.Content) <= shared.FileReviewLimit {
			shared.JSON(w, 200, file)
			return
		}
	}
	shared.Error(w, 503, "REPOSITORY_VIEW_UNAVAILABLE")
}

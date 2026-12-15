package api

import (
	"net/http"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func (s *Server) workerLimit(w http.ResponseWriter, r *http.Request) error {
	project := r.PathValue("id")
	if project == "" {
		if !s.admin(w, r) {
			return nil
		}
	} else if !s.projectAdmin(w, r, project) {
		return nil
	}
	if r.Method == http.MethodPost {
		var input struct {
			SoftLimit *int32 `json:"soft_limit"`
		}
		if !decodeRouteBody(w, r, &input) {
			return nil
		}
		if input.SoftLimit == nil || *input.SoftLimit < 0 {
			return invalidRequest
		}
		if err := s.Store.SetWorkerLimit(r.Context(), project, int(*input.SoftLimit)); err != nil {
			if err == store.ErrNotFound {
				shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
				return nil
			}
			return storageFailure.wrap(err)
		}
	}
	limits, err := s.Store.WorkerLimits(r.Context(), project, s.cfg.WorkerDefaults)
	if err != nil {
		return storageFailure.wrap(err)
	}
	out := limits.Global
	if project != "" {
		out = limits.Project
	}
	w.Header().Set("Cache-Control", "no-store")
	shared.JSON(w, 200, out)
	return nil
}

// Preview a selection without allocating capacity or exposing other projects'
// worker counts. Repeated IDs and workers already reserved add no new demand.
func (s *Server) checkWorkerLimits(w http.ResponseWriter, r *http.Request) error {
	var input struct {
		IDs []string `json:"workspace_ids"`
	}
	if !decodeRouteBody(w, r, &input) {
		return nil
	}
	if len(input.IDs) == 0 {
		return invalidRequest
	}
	selected := make(map[string]bool, len(input.IDs))
	for _, id := range input.IDs {
		if !shared.ValidID(id) {
			return invalidRequest
		}
		selected[id] = true
	}
	starts, err := s.Store.PendingStarts(r.Context(), selected)
	if err == store.ErrNotFound {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil
	}
	if err != nil {
		return storageFailure.wrap(err)
	}
	total := 0
	for project, n := range starts {
		if !s.AuthorizeProject(w, r, project) {
			return nil
		}
		total += n
	}
	warnings := map[string]int{}
	global := 0
	for project, n := range starts {
		limits, err := s.Store.WorkerLimits(r.Context(), project, s.cfg.WorkerDefaults)
		if err != nil {
			return storageFailure.wrap(err)
		}
		if limits.Project.ExceededBy(n) {
			warnings[project] = limits.Project.SoftLimit
		}
		if limits.Global.ExceededBy(total) {
			global = limits.Global.SoftLimit
		}
	}
	shared.JSON(w, 200, map[string]any{"projects": warnings, "global": global})
	return nil
}

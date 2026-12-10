package api

import (
	"context"
	"database/sql"
	"errors"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"

	"agent-workbench/internal/forge"
	"agent-workbench/internal/shared"
)

func (s *Server) registerProjectRepositories(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/projects/{id}/repositories", s.listProjectRepositories)
	mux.HandleFunc("POST /v1/projects/{id}/repositories", s.setProjectRepository)
	mux.HandleFunc("GET /v1/projects/{id}/repositories/{repository}/tree", s.browseProjectRepository)
	mux.HandleFunc("GET /v1/projects/{id}/repositories/{repository}/file", s.browseProjectRepository)
}

func (s *Server) listProjectRepositories(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.projectHumanActor(w, r); !ok {
		return
	}
	items, err := s.Store.ProjectRepositories(r.Context(), r.PathValue("id"))
	if err != nil {
		shared.Error(w, 503, "STORAGE_UNAVAILABLE")
		return
	}
	shared.JSON(w, 200, map[string]any{"items": items})
}

func (s *Server) setProjectRepository(w http.ResponseWriter, r *http.Request) {
	if !s.admin(w, r) || !s.AuthorizeProject(w, r, r.PathValue("id")) {
		return
	}
	var input struct {
		Connection string `json:"connection_id"`
		Enabled    *bool  `json:"enabled"`
	}
	if !decodeRouteBody(w, r, &input) {
		return
	}
	if !shared.ValidID(input.Connection) || input.Enabled == nil {
		shared.Error(w, 400, "INVALID_REQUEST")
		return
	}
	err := s.Store.SetProjectRepository(r.Context(), r.PathValue("id"), input.Connection, *input.Enabled)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		} else {
			shared.Error(w, 503, "STORAGE_UNAVAILABLE")
		}
		return
	}
	shared.JSON(w, 200, map[string]bool{"enabled": *input.Enabled})
}

func (s *Server) browseProjectRepository(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.projectHumanActor(w, r); !ok {
		return
	}
	connection, err := s.Store.ProjectRepository(r.Context(), r.PathValue("id"), r.PathValue("repository"))
	if err != nil {
		projectFileError(w, err)
		return
	}
	q := r.URL.Query()
	page := 1
	if raw := q.Get("page"); raw != "" {
		page, err = strconv.Atoi(raw)
	}
	folder, branch, commit := q.Get("folder"), q.Get("branch"), q.Get("commit")
	name := q.Get("name")
	file := strings.HasSuffix(r.Pattern, "/file")
	if err != nil || !forge.ValidBrowsePath(folder) || (file && (name == "" || strings.Contains(name, "/") || !forge.ValidBrowsePath(name) || commit == "")) {
		shared.Error(w, 400, "INVALID_REQUEST")
		return
	}
	hosts, err := s.forgeHosts(r.Context())
	if err != nil {
		writeForgeError(w, 503, err)
		return
	}
	for _, host := range hosts {
		if host.Name != connection.Host {
			continue
		}
		client := forge.Client{Host: host, HTTP: s.cfg.ForgeHTTP}
		ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
		defer cancel()
		if !file {
			directory, err := client.Browse(ctx, connection.Repository, branch, folder, commit, page)
			if err != nil {
				writeForgeError(w, 502, err)
				return
			}
			shared.JSON(w, 200, directory)
			return
		}
		data, err := client.BrowseFile(ctx, connection.Repository, branch, folder, commit, name, page)
		if err != nil {
			writeForgeError(w, 502, err)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Write(data)
		return
	}
	shared.Error(w, 409, "FORGE_HOST_REQUIRED")
}

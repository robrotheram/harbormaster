package main

import (
	"errors"
	"net/http"
	"os"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/workspace"
)

func serveReviewReader() error {
	project := os.Getenv("PROJECT_ID")
	token, err := shared.Secret("REVIEW_READER_TOKEN")
	if err != nil || len(token) < 32 || shared.ProjectNamespace(project) == "" {
		return errors.New("missing review reader identity")
	}
	return shared.Serve(":8080", reviewReaderHandler(project, token, "/project"))
}

func reviewReaderHandler(project, token, dir string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		shared.JSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	// Each process serves a single read-only project. Serialize snapshots to
	// bound Git scratch space and Trivy memory independently of the caller.
	slot := make(chan struct{}, 1)
	mux.Handle("POST /v1/projects/{id}/checkout", shared.RequireToken(token, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.PathValue("id") != project {
			shared.Error(w, 404, "WORKTREE_UNAVAILABLE")
			return
		}
		var in shared.ProjectBrowseRequest
		if !shared.Decode(w, r, &in, shared.ProjectBrowseWireLimit) {
			return
		}
		if !in.ReviewReaderRequest() {
			shared.Error(w, 400, "INVALID_REQUEST")
			return
		}
		select {
		case slot <- struct{}{}:
			defer func() { <-slot }()
		case <-r.Context().Done():
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		workspace.BrowseProjectMode(dir, "project-browse-read", in, w)
	})))
	return mux
}

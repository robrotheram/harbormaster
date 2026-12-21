package workspace

import (
	"agent-workbench/internal/shared"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

// BrowseProjectMode runs with only the project volume mounted and no worker credentials.
func BrowseProjectMode(dir, mode string, input shared.ProjectBrowseRequest, w http.ResponseWriter) {
	readOnly := mode == "project-browse-read"
	if !input.Valid() || readOnly && !input.ReadOnly() {
		shared.Error(w, 400, "INVALID_REQUEST")
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	var root *os.Root
	var err error
	if readOnly || input.Query.Review != nil && input.Query.Review.Action == "edit" {
		// Editing an existing checkout must not initialize any repositories.
		root, err = os.OpenRoot(dir)
	} else {
		root, err = openProject(ctx, dir, input.Repositories...)
	}
	if err != nil {
		shared.Error(w, 503, "WORKTREE_UNAVAILABLE")
		return
	}
	defer root.Close()
	m := Manager{project: root, readOnlyProject: readOnly, cfg: Config{Repositories: input.Repositories}}
	if readOnly {
		names := []string{".worktrees.lock", "worktrees", "main/.git"}
		for _, repo := range input.Repositories {
			names = append(names, filepath.Join("main", m.repositoryDirectory(repo.Name), ".git"))
		}
		for _, name := range names {
			info, err := root.Lstat(name)
			if os.IsNotExist(err) {
				shared.Error(w, 409, "PROJECT_REQUIRES_INITIALIZATION")
				return
			}
			if err != nil || (name == ".worktrees.lock" && !info.Mode().IsRegular()) || (name != ".worktrees.lock" && !info.IsDir()) {
				shared.Error(w, 503, "WORKTREE_UNAVAILABLE")
				return
			}
		}
	}
	if mode == "project-browse-prepare" {
		if err := withProjectLock(ctx, root, func() error { return m.ensureRepositories(ctx) }); err != nil {
			writeCheckoutError(w, err)
			return
		}
		shared.JSON(w, 200, struct{}{})
		return
	}
	var query any = input.Query
	if input.Action == "inspect" {
		query = struct {
			Path string `json:"path"`
		}{input.Path}
	}
	body, _ := json.Marshal(query)
	req, _ := http.NewRequestWithContext(ctx, "POST", "/project", bytes.NewReader(body))
	req.SetPathValue("work", input.Checkout)
	switch input.Action {
	case "repository":
		m.repositoryView(w, req)
	case "list":
		m.checkoutHandler(m.listReviewFiles)(w, req)
	case "inspect":
		m.checkoutHandler(m.inspectReviewFile)(w, req)
	}
}

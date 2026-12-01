package workspace

import (
	"agent-workbench/internal/shared"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"time"
)

// BrowseProject runs with only the project volume mounted and no worker credentials.
func BrowseProject(dir string, input shared.ProjectBrowseRequest, w http.ResponseWriter) {
	if !input.Valid() {
		shared.Error(w, 400, "INVALID_REQUEST")
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	root, err := openProject(ctx, dir, input.Repositories...)
	if err != nil {
		shared.Error(w, 503, "WORKTREE_UNAVAILABLE")
		return
	}
	defer root.Close()
	m := Manager{project: root, cfg: Config{Repositories: input.Repositories}}
	body, _ := json.Marshal(input.Query)
	if input.Action == "inspect" {
		body, _ = json.Marshal(struct {
			Path string `json:"path"`
		}{input.Path})
	}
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

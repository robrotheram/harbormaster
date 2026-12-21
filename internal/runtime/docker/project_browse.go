package docker

import (
	"agent-workbench/internal/shared"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"
)

func (c *Controller) registerProjectBrowse(mux *http.ServeMux) {
	slots := make(chan struct{}, 4)
	mux.HandleFunc("POST /v1/projects/{id}/checkout", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		var in shared.ProjectBrowseRequest
		if !c.cfg.ProjectWorktrees || c.cfg.RequireVerified || !shared.ValidID(id) {
			shared.Error(w, 404, "WORKTREE_UNAVAILABLE")
			return
		}
		if !shared.Decode(w, r, &in, shared.RepositoryQueryWireLimit+32768) {
			return
		}
		if !in.Valid() {
			shared.Error(w, 400, "INVALID_REQUEST")
			return
		}
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
		case <-r.Context().Done():
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		status, data, err := c.readProjectVolume(ctx, id, in)
		if err != nil {
			shared.Error(w, 503, "WORKTREE_UNAVAILABLE")
			return
		}
		shared.JSON(w, status, data)
	})
}

// Execute the reader with a bounded lifetime, no network, no grant, and no
// worker home. Exec output goes to this request rather than container logs.
func (c *Controller) readProjectVolume(ctx context.Context, id string, in shared.ProjectBrowseRequest) (int, json.RawMessage, error) {
	vol, err := c.projectVolume(ctx, id)
	if err != nil {
		return 0, nil, err
	}
	if !in.ReadOnly() {
		return c.runProjectReader(ctx, id, vol, "project-browse", in)
	}
	status, data, err := c.runProjectReader(ctx, id, vol, "project-browse-read", in)
	var reason shared.APIError
	if err != nil || status != 409 || json.Unmarshal(data, &reason) != nil || reason.Code != "PROJECT_REQUIRES_INITIALIZATION" {
		return status, data, err
	}
	if status, data, err = c.runProjectReader(ctx, id, vol, "project-browse-prepare", in); err != nil || status != 200 {
		return status, data, err
	}
	return c.runProjectReader(ctx, id, vol, "project-browse-read", in)
}

func (c *Controller) runProjectReader(ctx context.Context, id, vol, mode string, in shared.ProjectBrowseRequest) (int, json.RawMessage, error) {
	body := map[string]any{"Image": c.cfg.Image, "User": "10001:10001", "Entrypoint": []string{"/bin/sleep"}, "Cmd": []string{"45"}, "Healthcheck": map[string]any{"Test": []string{"NONE"}}, "Labels": map[string]string{"workbench.project": id, "workbench.deployment": c.cfg.Deployment, "workbench.purpose": "repository-reader"}, "HostConfig": map[string]any{"AutoRemove": true, "NetworkMode": "none", "ReadonlyRootfs": true, "Tmpfs": map[string]string{"/tmp": "rw,nosuid,nodev,noexec,size=96m,mode=1777"}, "CapDrop": []string{"ALL"}, "SecurityOpt": []string{"no-new-privileges:true"}, "Memory": 256 << 20, "MemorySwap": 256 << 20, "NanoCpus": int64(1e9), "PidsLimit": 48, "LogConfig": map[string]any{"Type": "none"}, "Mounts": []any{map[string]any{"Type": "volume", "Source": vol, "Target": "/project", "ReadOnly": mode == "project-browse-read"}}}}
	var container, exec struct{ ID string }
	if err := c.Docker.call(ctx, "POST", "/containers/create", body, &container); err != nil {
		return 0, nil, err
	}
	if !shared.ValidID(container.ID) {
		return 0, nil, errors.New("invalid container id")
	}
	base := "/containers/" + container.ID
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = c.Docker.call(cleanup, "DELETE", base+"?force=1", nil, nil)
	}()
	if err := c.Docker.call(ctx, "POST", base+"/start", nil, nil); err != nil {
		return 0, nil, err
	}
	data, _ := json.Marshal(in)
	if err := c.Docker.call(ctx, "POST", base+"/exec", map[string]any{"AttachStdout": true, "Tty": true, "User": "10001:10001", "Cmd": []string{"/usr/local/bin/service", mode, string(data)}}, &exec); err != nil {
		return 0, nil, err
	}
	if !shared.ValidID(exec.ID) {
		return 0, nil, errors.New("invalid exec id")
	}
	req, err := http.NewRequestWithContext(ctx, "POST", c.Docker.Base+"/exec/"+exec.ID+"/start", bytes.NewBufferString(`{"Detach":false,"Tty":true}`))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := c.Docker.HTTP.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	var result struct {
		Status int
		Body   json.RawMessage
	}
	limit := int64(2 << 20)
	if in.Action == "inspect" || in.Query.Candidate != nil && in.Query.Candidate.Source || in.Query.Review != nil && in.Query.Review.FileSide != "" {
		limit = shared.FileReviewWireLimit
	}
	if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, limit)).Decode(&result) != nil || result.Status < 200 || result.Status > 599 || !json.Valid(result.Body) {
		return 0, nil, errors.New("invalid project reader response")
	}
	return result.Status, result.Body, nil
}

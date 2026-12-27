package docker

import (
	"agent-workbench/internal/shared"
	"bytes"
	"context"
	"encoding/binary"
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
		if !shared.Decode(w, r, &in, shared.ProjectBrowseWireLimit) {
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
	if in.Query.Review != nil && in.Query.Review.Action == "security-scan" {
		// An advisory check may inspect an existing checkout only. Never
		// retry it by mounting an uninitialized project for writing.
		return status, data, err
	}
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
	mounts := []any{map[string]any{
		"Type": "volume", "Source": vol, "Target": "/project", "ReadOnly": mode == "project-browse-read",
	}}
	if mode == "project-browse-read" && in.Query.Review != nil && in.Query.Review.Action == "security-scan" {
		// Missing or untrusted storage must still allow secret and configuration checks.
		if db, err := c.reviewDBMount(ctx, true); err == nil {
			mounts = append(mounts, db)
		}
	}
	body := map[string]any{
		"Image": c.cfg.Image, "User": "10001:10001", "Entrypoint": []string{"/bin/sleep"}, "Cmd": []string{"45"},
		"Healthcheck": map[string]any{"Test": []string{"NONE"}},
		"Labels":      map[string]string{"workbench.project": id, "workbench.deployment": c.cfg.Deployment, "workbench.purpose": "repository-reader"},
		"HostConfig": map[string]any{
			"AutoRemove": true, "NetworkMode": "none", "ReadonlyRootfs": true,
			"Tmpfs":   map[string]string{"/tmp": "rw,nosuid,nodev,noexec,size=96m,mode=1777"},
			"CapDrop": []string{"ALL"}, "SecurityOpt": []string{"no-new-privileges:true"},
			"Memory": 256 << 20, "MemorySwap": 256 << 20, "NanoCpus": int64(1e9), "PidsLimit": 48,
			"LogConfig": map[string]any{"Type": "none"}, "Mounts": mounts,
		},
	}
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
	data, err := json.Marshal(in)
	if err != nil || len(data) > shared.ProjectBrowseWireLimit {
		return 0, nil, errors.New("invalid project reader input")
	}
	// A file can exceed the kernel's limit for one argument. Keep its contents
	// out of Docker exec metadata and send them over the non-TTY input stream.
	stdin := in.Query.Review != nil && in.Query.Review.FileMutation()
	arg := "-"
	if !stdin {
		arg = string(data)
	}
	if err := c.Docker.call(ctx, "POST", base+"/exec", map[string]any{
		"AttachStdout": true, "AttachStdin": stdin, "Tty": !stdin,
		"User": "10001:10001", "Cmd": []string{"/usr/local/bin/service", mode, arg},
	}, &exec); err != nil {
		return 0, nil, err
	}
	if !shared.ValidID(exec.ID) {
		return 0, nil, errors.New("invalid exec id")
	}
	url := c.Docker.Base + "/exec/" + exec.ID + "/start"
	if stdin {
		output, err := c.Docker.projectFileExec(ctx, url, data)
		if err != nil {
			return 0, nil, err
		}
		return decodeProjectResult(output)
	}
	req, err := http.NewRequestWithContext(ctx, "POST", url, bytes.NewBufferString(`{"Detach":false,"Tty":true}`))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := c.Docker.HTTP.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return 0, nil, errors.New("invalid project reader response")
	}
	limit := int64(2 << 20)
	if in.Action == "inspect" || in.Query.Candidate != nil && in.Query.Candidate.Source || in.Query.Review != nil && in.Query.Review.FileSide != "" {
		limit = shared.FileReviewWireLimit
	}
	return decodeProjectResult(io.LimitReader(res.Body, limit))
}

func decodeProjectResult(output io.Reader) (int, json.RawMessage, error) {
	var result struct {
		Status int
		Body   json.RawMessage
	}
	if json.NewDecoder(output).Decode(&result) != nil || result.Status < 200 || result.Status > 599 || !json.Valid(result.Body) {
		return 0, nil, errors.New("invalid project reader response")
	}
	return result.Status, result.Body, nil
}

func (d *Docker) projectFileExec(ctx context.Context, url string, input []byte) (io.Reader, error) {
	req, err := http.NewRequestWithContext(ctx, "POST", url, bytes.NewBufferString(`{"Detach":false,"Tty":false}`))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Upgrade", "tcp")
	// After the upgrade the transport hands the connection to us. Use the
	// request deadline directly so the client's timeout wrapper doesn't hide Write.
	client := *d.HTTP
	client.Timeout = 0
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	stop := context.AfterFunc(ctx, func() { res.Body.Close() })
	defer stop()
	stdin, ok := res.Body.(io.Writer)
	if res.StatusCode != http.StatusSwitchingProtocols || !ok {
		return nil, errors.New("project reader input unavailable")
	}
	if _, err := io.Copy(stdin, bytes.NewReader(input)); err != nil {
		return nil, err
	}
	// Non-TTY Docker streams prefix every frame with a stream ID, three
	// reserved bytes and a big-endian length. Mutations return only a digest.
	var output bytes.Buffer
	var header [8]byte
	for {
		if _, err := io.ReadFull(res.Body, header[:]); err == io.EOF {
			return &output, nil
		} else if err != nil {
			return nil, err
		}
		size := int64(binary.BigEndian.Uint32(header[4:]))
		if header[0] != 1 || size == 0 || size > 8192-int64(output.Len()) {
			return nil, errors.New("invalid project reader frame")
		}
		if _, err := io.CopyN(&output, res.Body, size); err != nil {
			return nil, err
		}
	}
}

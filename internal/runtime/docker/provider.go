package docker

import (
	"context"
	"errors"
	"net/http"
	"time"

	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
)

func (c *Controller) providerVolume(provider string) string {
	return c.name("provider-" + provider)
}

func (c *Controller) providerLabels(provider string) map[string]string {
	return map[string]string{"workbench.deployment": c.cfg.Deployment, "workbench.purpose": "provider-" + provider}
}

func providerMount(cache string, readOnly bool) map[string]any {
	return map[string]any{"Type": "volume", "Source": cache, "Target": "/opt/provider-cache", "ReadOnly": readOnly}
}

// The image's /opt/<provider> symlink selects the locked package digest. Docker
// can stat the executable in a stopped worker, including its mounted volume.
func (c *Controller) prepareProvider(ctx context.Context, worker containerInfo, provider string) error {
	unlock := c.providerLocks.Lock(provider)
	defer unlock()
	path := "/containers/" + worker.ID + "/archive?path=/opt/" + provider + "/" + provider
	err := c.Docker.call(ctx, http.MethodHead, path, nil, nil)
	var missing protocol.APIError
	if !errors.As(err, &missing) || missing.Status != http.StatusNotFound {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}

	// Only the initializer gets a writable cache and registry access. It uses
	// the worker's immutable image ID, with no grants or project/data volumes.
	// AutoRemove lets a slow download finish even if the start request expires.
	var init struct{ ID string }
	spec := map[string]any{
		"Image": worker.Image, "User": "10001:10001", "Labels": c.providerLabels(provider),
		"Env":         []string{"WORKSPACE_AGENT=" + provider},
		"Entrypoint":  []string{"/usr/local/bin/service", "install-provider"},
		"Healthcheck": map[string]any{"Test": []string{"NONE"}},
		"HostConfig": map[string]any{
			"AutoRemove": true, "NetworkMode": "bridge", "ReadonlyRootfs": true,
			"CapDrop": []string{"ALL"}, "SecurityOpt": []string{"no-new-privileges:true"},
			"Memory": 512 << 20, "MemorySwap": 512 << 20, "NanoCpus": int64(1e9), "PidsLimit": 16,
			"Mounts": []any{providerMount(c.providerVolume(provider), false)},
		},
	}
	if err := c.Docker.call(ctx, "POST", "/containers/create", spec, &init); err != nil {
		return err
	}
	if !shared.ValidID(init.ID) {
		return errors.New("invalid provider initializer ID")
	}
	base := "/containers/" + init.ID
	if err := c.Docker.call(ctx, "POST", base+"/start", nil, nil); err != nil {
		cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = c.Docker.call(cleanup, "DELETE", base, nil, nil)
		return err
	}
	wait, cancel := context.WithTimeout(ctx, 27*time.Second)
	defer cancel()
	// Docker sends the headers immediately. Read the response body to wait
	// for exit. If AutoRemove raced the wait, check the published file.
	var result struct{ StatusCode int }
	err = c.Docker.call(wait, "POST", base+"/wait?condition=not-running", nil, &result)
	if err != nil && (!errors.As(err, &missing) || missing.Status != http.StatusNotFound) {
		return err
	}
	if result.StatusCode != 0 {
		return errors.New("provider installer exited unsuccessfully")
	}
	return c.Docker.call(ctx, http.MethodHead, path, nil, nil)
}

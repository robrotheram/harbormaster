package docker

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"agent-workbench/internal/shared"
)

// The only host-wide volume contains public Trivy data, shared by all
// projects on this daemon. Reject foreign, project and workspace volumes.
func (c *Controller) reviewDBMount(ctx context.Context, readOnly bool) (map[string]any, error) {
	name := c.reviewDBVolume
	if name == "" {
		return nil, errors.New("review database volume unavailable")
	}
	if err := c.ensureVolume(ctx, name, map[string]string{"workbench.purpose": "trivy-db-v2"}, 0, ""); err != nil {
		return nil, err
	}
	return map[string]any{
		"Type": "volume", "Source": name, "Target": "/opt/review/cache", "ReadOnly": readOnly,
		// Only the updater may initialize the empty volume's UID and mode.
		"VolumeOptions": map[string]bool{"NoCopy": readOnly},
	}, nil
}

// MaintainReviewDB runs in the existing Docker controller. The helper records
// successful UTC days under a volume lock so restarts and other controllers
// do not cause another download. An unavailable registry never blocks startup.
func (c *Controller) MaintainReviewDB(ctx context.Context) {
	if !c.cfg.ProjectWorktrees || c.cfg.RequireVerified {
		return
	}
	runReviewDBUpdates(ctx, c.refreshReviewDB)
}

func runReviewDBUpdates(ctx context.Context, update func(context.Context) error) {
	for ctx.Err() == nil {
		err := update(ctx)
		if ctx.Err() != nil {
			return
		}
		now := time.Now().UTC()
		delay := now.Truncate(24 * time.Hour).Add(24 * time.Hour).Sub(now)
		if err != nil {
			delay = min(delay, time.Hour)
			slog.Warn("Trivy database refresh failed", "error", err, "retry_in", delay)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
	}
}

// This fixed command is the only writer. It has outbound registry access
// but receives no grant, Docker socket, agent home or project mount.
func (c *Controller) refreshReviewDB(parent context.Context) error {
	ctx, cancel := context.WithTimeout(parent, 9*time.Minute)
	defer cancel()
	mount, err := c.reviewDBMount(ctx, false)
	if err != nil {
		return err
	}
	spec := map[string]any{
		"Image": c.cfg.Image, "User": "10001:10001",
		"Entrypoint":  []string{"/usr/local/bin/service", "refresh-review-db"},
		"Healthcheck": map[string]any{"Test": []string{"NONE"}},
		"Labels":      map[string]string{"workbench.deployment": c.cfg.Deployment, "workbench.purpose": "trivy-db-update"},
		"HostConfig": map[string]any{
			"NetworkMode": "bridge", "ReadonlyRootfs": true,
			"CapDrop": []string{"ALL"}, "SecurityOpt": []string{"no-new-privileges:true"},
			"Memory": 512 << 20, "MemorySwap": 512 << 20, "NanoCpus": int64(1e9), "PidsLimit": 48,
			"Mounts": []any{mount},
		},
	}
	var updater struct{ ID string }
	if err := c.Docker.call(ctx, "POST", "/containers/create", spec, &updater); err != nil {
		return err
	}
	if !shared.ValidID(updater.ID) {
		return errors.New("invalid database updater ID")
	}
	base := "/containers/" + updater.ID
	// A same-day refresh can exit before /wait. Keep its exit status until
	// we collect it, then clean up even when the controller is stopping.
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = c.Docker.call(cleanup, "DELETE", base+"?force=1", nil, nil)
	}()
	if err := c.Docker.call(ctx, "POST", base+"/start", nil, nil); err != nil {
		return err
	}
	// The normal Docker client times out after 35s. The bounded download
	// can take several minutes on first use. Keep other RPC limits unchanged.
	client := *c.Docker.HTTP
	client.Timeout = 0
	wait := Docker{HTTP: &client, Base: c.Docker.Base}
	var result struct{ StatusCode *int }
	if err := wait.call(ctx, "POST", base+"/wait?condition=not-running", nil, &result); err != nil {
		return err
	}
	if result.StatusCode == nil {
		return errors.New("missing database updater exit status")
	}
	if *result.StatusCode != 0 {
		return fmt.Errorf("Trivy database updater exited with status %d", *result.StatusCode)
	}
	return nil
}

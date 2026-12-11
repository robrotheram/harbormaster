package docker

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"strconv"
	"time"

	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
)

type volumeInfo struct {
	Name, Driver    string
	Labels, Options map[string]string
}

func volumeName(name string, size int64) string {
	if size > 0 {
		return name + "-bounded"
	}
	return name
}

func (c *Controller) persistentVolume(ctx context.Context, base string, labels map[string]string, size int64) (string, error) {
	name := volumeName(base, size)
	alternate := base
	if size == 0 {
		alternate = base + "-bounded"
	}
	return name, c.ensureVolume(ctx, name, labels, size, alternate)
}

// Inspect the actual engine response, including after a concurrent create.
func (c *Controller) ensureVolume(ctx context.Context, name string, labels map[string]string, size int64, alternate string) error {
	var options map[string]string
	if size > 0 {
		options = map[string]string{"size": strconv.FormatInt(size, 10)}
	}
	var vol volumeInfo
	err := c.Docker.call(ctx, "GET", "/volumes/"+name, nil, &vol)
	var missing protocol.APIError
	if errors.As(err, &missing) && missing.Status == 404 {
		if alternate != "" {
			err = c.Docker.call(ctx, "GET", "/volumes/"+alternate, nil, nil)
			if err == nil {
				return fmt.Errorf("volume %s requires offline migration before creating %s", alternate, name)
			}
			if !errors.As(err, &missing) || missing.Status != 404 {
				return err
			}
		}
		err = c.Docker.call(ctx, "POST", "/volumes/create", map[string]any{"Name": name, "Driver": "local", "DriverOpts": options, "Labels": labels}, &vol)
	}
	if err != nil {
		return err
	}
	if vol.Name != name || vol.Driver != "local" || !maps.Equal(options, vol.Options) {
		return fmt.Errorf("volume %s does not match configured storage policy", name)
	}
	for _, key := range []string{"workbench.workspace", "workbench.home", "workbench.project", "workbench.deployment", "workbench.purpose"} {
		if vol.Labels[key] != labels[key] {
			return fmt.Errorf("volume %s ownership mismatch", name)
		}
	}
	return nil
}

// Verify kernel enforcement through the worker image before serving requests.
func (c *Controller) ProbeVolumeQuota(ctx context.Context) error {
	if c.cfg.DataQuota == 0 {
		return nil
	}
	name := c.name(shared.NewID("quota-probe-"))
	if err := c.ensureVolume(ctx, name, map[string]string{"workbench.deployment": c.cfg.Deployment, "workbench.purpose": "quota-probe"}, 1<<20, ""); err != nil {
		return err
	}
	remove := func(path string) {
		cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = c.Docker.call(cleanup, "DELETE", path, nil, nil)
	}
	defer remove("/volumes/" + name)
	control := name + "-control"
	if err := c.ensureVolume(ctx, control, map[string]string{"workbench.deployment": c.cfg.Deployment, "workbench.purpose": "quota-probe"}, 4<<20, ""); err != nil {
		return err
	}
	defer remove("/volumes/" + control)
	var probe struct{ ID string }
	spec := map[string]any{"Image": c.cfg.Image, "User": "10001:10001", "Entrypoint": []string{"/usr/local/bin/service"}, "Cmd": []string{"volume-quota-probe"}, "NetworkDisabled": true, "HostConfig": map[string]any{"NetworkMode": "none", "ReadonlyRootfs": true, "CapDrop": []string{"ALL"}, "SecurityOpt": []string{"no-new-privileges:true"}, "Mounts": []any{map[string]any{"Type": "volume", "Source": name, "Target": "/data"}, map[string]any{"Type": "volume", "Source": control, "Target": "/project"}}}}
	if err := c.Docker.call(ctx, "POST", "/containers/create", spec, &probe); err != nil {
		return err
	}
	if !shared.ValidID(probe.ID) {
		return errors.New("invalid storage probe container")
	}
	base := "/containers/" + probe.ID
	defer remove(base + "?force=1")
	if err := c.Docker.call(ctx, "POST", base+"/start", nil, nil); err != nil {
		return err
	}
	var result struct{ StatusCode *int }
	if err := c.Docker.call(ctx, "POST", base+"/wait?condition=not-running", nil, &result); err != nil {
		return err
	}
	if result.StatusCode == nil || *result.StatusCode != 0 {
		return errors.New("worker image did not confirm kernel project quota enforcement")
	}
	return nil
}

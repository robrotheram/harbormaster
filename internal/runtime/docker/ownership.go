package docker

import (
	"agent-workbench/internal/runtime/protocol"
	"context"
	"errors"
)

func (c *Controller) ownedLabels(id string, spec protocol.WorkspaceSpec) map[string]string {
	labels := c.labels(id)
	labels["workbench.project"], labels["workbench.home"] = spec.ProjectID, spec.HomeID
	return labels
}

func RuntimeCapabilities() protocol.RuntimeCapability {
	caps := protocol.DevelopmentCapability("docker", "1", 512<<20)
	caps.BranchSeed = true
	caps.NetworkModes = append(caps.NetworkModes, "open")
	return caps
}

// Docker can return an existing volume from create. Verify the labels from
// the engine even when the initial lookup missed a concurrently created volume.
func (c *Controller) projectVolume(ctx context.Context, project string) (string, error) {
	name := c.name("project-"+project) + "-checkouts"
	labels := map[string]string{"workbench.project": project, "workbench.deployment": c.cfg.Deployment, "workbench.purpose": "project-checkouts"}
	var volume struct {
		Labels  map[string]string
		Driver  string
		Options map[string]string
	}
	err := c.Docker.call(ctx, "GET", "/volumes/"+name, nil, &volume)
	var missing protocol.APIError
	if errors.As(err, &missing) && missing.Status == 404 {
		err = c.Docker.call(ctx, "POST", "/volumes/create", map[string]any{"Name": name, "Driver": "local", "Labels": labels}, &volume)
	}
	if err != nil {
		return "", err
	}
	if volume.Driver != "local" || len(volume.Options) != 0 || volume.Labels["workbench.workspace"] != "" {
		return "", errors.New("invalid project checkout volume")
	}
	for key, value := range labels {
		if volume.Labels[key] != value {
			return "", errors.New("project volume ownership mismatch")
		}
	}
	return name, nil
}

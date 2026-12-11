package docker

import (
	"agent-workbench/internal/runtime/protocol"
	"context"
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
	return c.persistentVolume(ctx, name, labels, c.cfg.ProjectQuota)
}

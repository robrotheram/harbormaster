package kubernetes

import (
	"context"
	"errors"
	"net/url"

	"agent-workbench/internal/runtime/protocol"
)

// Verify retained claims before resuming a Sandbox. Never adopt an unlabelled,
// cross-home or differently fenced claim, even if the Sandbox labels match.
func (k *Kubernetes) storageEvidence(ctx context.Context, r kubeResource) error {
	var list struct {
		Items []struct {
			Metadata struct {
				Labels map[string]string `json:"labels"`
			} `json:"metadata"`
			Spec struct {
				StorageClassName string   `json:"storageClassName"`
				AccessModes      []string `json:"accessModes"`
			} `json:"spec"`
		} `json:"items"`
	}
	selector := url.QueryEscape("workbench.workspace=" + r.Metadata.Labels["workbench.workspace"])
	if err := k.call(ctx, "GET", "/api/v1/namespaces/"+r.Metadata.Namespace+"/persistentvolumeclaims?labelSelector="+selector, nil, &list); err != nil {
		return err
	}
	if len(list.Items) != 1 {
		return errors.New("private storage missing or ambiguous")
	}
	p := list.Items[0]
	if protocol.CheckOwnership(p.Metadata.Labels, protocol.WorkspaceSpec{ProjectID: r.Metadata.Labels["workbench.project"], HomeID: r.Metadata.Labels["workbench.home"]}) != nil || p.Metadata.Labels["workbench.deployment"] != k.cfg.Deployment || p.Metadata.Labels["workbench.generation"] != r.Metadata.Labels["workbench.generation"] || p.Spec.StorageClassName != k.cfg.StorageClass || len(p.Spec.AccessModes) != 1 || p.Spec.AccessModes[0] != "ReadWriteOncePod" {
		return errors.New("private storage ownership or fence drift")
	}
	return nil
}

const projectClaimName = "harbormaster-project-checkouts"

// Project volumes are provisioned separately from worker homes. A project opts
// in with a labelled RWX claim in its dedicated worker namespace.
func (k *Kubernetes) projectClaim(ctx context.Context, project, namespace string) (string, error) {
	if k.cfg.ProjectStorageClass == "" || namespace != workspaceNamespace(project) || !k.cfg.ProvisionWorkspaceNamespaces {
		return "", nil
	}
	var claim struct {
		Metadata struct {
			UID               string
			Labels            map[string]string
			DeletionTimestamp *string
		}
		Spec struct {
			StorageClassName string
			AccessModes      []string
			VolumeMode       string
		}
	}
	err := k.call(ctx, "GET", "/api/v1/namespaces/"+namespace+"/persistentvolumeclaims/"+projectClaimName, nil, &claim)
	if isNotFound(err) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	labels := claim.Metadata.Labels
	if claim.Metadata.UID == "" || claim.Metadata.DeletionTimestamp != nil || labels["workbench.deployment"] != k.cfg.Deployment || labels["workbench.project"] != project || labels["workbench.workspace"] != "" || claim.Spec.StorageClassName != k.cfg.ProjectStorageClass || len(claim.Spec.AccessModes) != 1 || claim.Spec.AccessModes[0] != "ReadWriteMany" || claim.Spec.VolumeMode == "Block" {
		return "", errors.New("project checkout claim ownership or storage mismatch")
	}
	return claim.Metadata.UID, nil
}

func projectVolume() map[string]any {
	return map[string]any{"name": "project", "persistentVolumeClaim": map[string]string{"claimName": projectClaimName}}
}
func projectMount() map[string]string {
	return map[string]string{"name": "project", "mountPath": "/project"}
}
func projectEnv() map[string]any {
	return map[string]any{"name": "PROJECT_FILES_DIR", "value": "/project"}
}

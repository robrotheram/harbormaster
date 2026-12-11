package kubernetes

import (
	"context"
	"crypto/subtle"
	"errors"
	"net/http"

	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
)

// Stage the Secret while the Sandbox is confirmed suspended. A retry can
// finish the same staged rotation if updating the Sandbox failed.
func (k *Kubernetes) resumeSandbox(ctx context.Context, sandbox kubeResource, updateImage bool, claim string) error {
	meta := sandbox.Metadata
	labels := meta.Labels
	id := labels["workbench.workspace"]
	secretPath := "/api/v1/namespaces/" + meta.Namespace + "/secrets/" + meta.Name + "-grant"
	var secret struct {
		kubeResource
		Data map[string][]byte `json:"data"`
	}
	if err := k.call(ctx, http.MethodGet, secretPath, nil, &secret); err != nil {
		return err
	}
	secretLabels := secret.Metadata.Labels
	owner := protocol.WorkspaceSpec{ProjectID: labels["workbench.project"], HomeID: labels["workbench.home"]}
	if protocol.CheckOwnership(secretLabels, owner) != nil ||
		secretLabels["workbench.workspace"] != id || secretLabels["workbench.deployment"] != k.cfg.Deployment ||
		secretLabels["workbench.generation"] != labels["workbench.generation"] ||
		meta.ResourceVersion == "" || secret.Metadata.ResourceVersion == "" {
		return errors.New("grant ownership or resource version mismatch")
	}
	generation := grantGeneration(secret.kubeResource)
	if generation == "" || generation == grantGeneration(sandbox) ||
		subtle.ConstantTimeCompare(secret.Data["token"], []byte(protocol.WorkerCredentials(k.cfg.GrantSecret, id, generation))) != 1 {
		generation = shared.NewID("gen_")
		patch := map[string]any{
			"metadata": map[string]any{"resourceVersion": secret.Metadata.ResourceVersion, "labels": map[string]string{"workbench.grant-generation": generation}},
			"data":     map[string][]byte{"token": []byte(protocol.WorkerCredentials(k.cfg.GrantSecret, id, generation))},
		}
		if err := k.call(ctx, http.MethodPatch, secretPath, patch, nil); err != nil {
			return err
		}
	}
	addProject := claim != "" && labels["workbench.project-claim"] == ""
	if updateImage || addProject {
		patch := jsonPatch{
			{"op": "test", "path": "/metadata/resourceVersion", "value": meta.ResourceVersion},
		}
		if updateImage {
			patch = append(patch, map[string]any{"op": "replace", "path": "/spec/podTemplate/spec/containers/0/image", "value": k.cfg.Image})
		}
		patch = append(patch, jsonPatch{
			{"op": "add", "path": "/metadata/labels/workbench.grant-generation", "value": generation},
			{"op": "add", "path": "/spec/podTemplate/metadata/labels/workbench.grant-generation", "value": generation},
			{"op": "replace", "path": "/spec/operatingMode", "value": "Running"},
		}...)
		if addProject {
			for _, edit := range []struct {
				path  string
				value any
			}{
				{"/spec/podTemplate/spec/volumes/-", projectVolume()},
				{"/spec/podTemplate/spec/containers/0/volumeMounts/-", projectMount()},
				{"/spec/podTemplate/spec/containers/0/env/-", projectEnv()},
				{"/metadata/labels/workbench.project-claim", claim},
				{"/spec/podTemplate/metadata/labels/workbench.project-claim", claim},
			} {
				patch = append(patch, map[string]any{"op": "add", "path": edit.path, "value": edit.value})
			}
		}
		return k.call(ctx, http.MethodPatch, k.collection(meta.Namespace)+"/"+meta.Name, patch, nil)
	}
	generationLabels := map[string]string{"workbench.grant-generation": generation}
	patch := map[string]any{
		"metadata": map[string]any{"resourceVersion": meta.ResourceVersion, "labels": generationLabels},
		"spec": map[string]any{
			"operatingMode": "Running",
			"podTemplate":   map[string]any{"metadata": map[string]any{"labels": generationLabels}},
		},
	}
	return k.call(ctx, http.MethodPatch, k.collection(meta.Namespace)+"/"+meta.Name, patch, nil)
}

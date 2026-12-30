package kubernetes

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"

	"agent-workbench/internal/shared"
)

// Readers are provisioned separately from workers. Never use a live workspace
// or a caller-provided address for this operation.
func (k *Kubernetes) reviewCheckout(w http.ResponseWriter, r *http.Request) {
	project := r.PathValue("id")
	ns := workspaceNamespace(project)
	if ns == "" || !k.cfg.ReviewProjects[project] || k.cfg.RequireVerified || k.workspaceNamespace(project) != ns {
		shared.Error(w, 404, "WORKTREE_UNAVAILABLE")
		return
	}
	var in shared.ProjectBrowseRequest
	if !shared.Decode(w, r, &in, shared.ProjectBrowseWireLimit) {
		return
	}
	if !in.ReviewReaderRequest() {
		shared.Error(w, 404, "WORKTREE_UNAVAILABLE")
		return
	}
	ctx := r.Context()
	unavailable := func() { shared.Error(w, 503, "WORKTREE_UNAVAILABLE") }
	if k.checkWorkspaceRoute(ctx, ns, project) != nil || k.checkNetworkPolicies(ctx, ns, project, true) != nil {
		unavailable()
		return
	}
	uid, err := k.projectClaim(ctx, project, ns)
	if err != nil || uid == "" {
		unavailable()
		return
	}
	var secret struct {
		Metadata struct{ Labels map[string]string }
		Data     map[string][]byte
	}
	if k.call(ctx, "GET", "/api/v1/namespaces/"+ns+"/secrets/review-reader", nil, &secret) != nil ||
		secret.Metadata.Labels["workbench.project"] != project || secret.Metadata.Labels["workbench.project-claim"] != uid || len(secret.Data["token"]) < 32 {
		unavailable()
		return
	}
	// A scan needs the repository layout, never its upstream addresses.
	for i := range in.Repositories {
		in.Repositories[i].Remote = ""
	}
	data, err := json.Marshal(in)
	if err != nil {
		unavailable()
		return
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://review-reader."+ns+".svc:8080/v1/projects/"+project+"/checkout", bytes.NewReader(data))
	if err != nil {
		unavailable()
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+string(secret.Data["token"]))
	res, err := k.agentHTTP.Do(req)
	if err != nil {
		unavailable()
		return
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusConflict {
		shared.Error(w, 409, "WORKTREE_REVIEW_CHANGED")
		return
	}
	const limit = 2 << 20
	body, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil || len(body) > limit || res.StatusCode != http.StatusOK || !json.Valid(body) {
		unavailable()
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	shared.JSON(w, 200, json.RawMessage(body))
}

// Unknown additive rules must explicitly select a different application.
func excludesReader(spec map[string]any) bool {
	selector, _ := spec["podSelector"].(map[string]any)
	labels, _ := selector["matchLabels"].(map[string]any)
	app, _ := labels["app"].(string)
	return app != "" && app != "review-reader"
}

func readerPolicy(core string) map[string]any {
	return map[string]any{
		"podSelector": map[string]any{
			"matchLabels":      map[string]any{"app": "review-reader"},
			"matchExpressions": []any{map[string]any{"key": "workbench.workspace", "operator": "DoesNotExist"}},
		},
		"policyTypes": []any{"Ingress", "Egress"},
		"ingress": []any{map[string]any{
			"from": []any{map[string]any{
				"namespaceSelector": map[string]any{"matchLabels": map[string]any{"kubernetes.io/metadata.name": core}},
				"podSelector":       map[string]any{"matchLabels": map[string]any{"app": "runtime-controller"}},
			}},
			"ports": []any{map[string]any{"protocol": "TCP", "port": float64(8080)}},
		}},
	}
}

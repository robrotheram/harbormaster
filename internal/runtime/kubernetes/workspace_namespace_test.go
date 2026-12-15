package kubernetes

import (
	"agent-workbench/internal/runtime/protocol"
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestWorkspaceNamespacesArePrivateRetainedAndRediscovered(t *testing.T) {
	k, fake := kubeProvider(t)
	k.cfg.ProvisionWorkspaceNamespaces = true
	k.cfg.SharedGatewayProject = "default"
	objects := fake.provisionNamespaces(k)
	ctx := context.Background()
	projects := []string{"prj_" + strings.Repeat("a", 32), "prj_" + strings.Repeat("b", 32)}
	for _, p := range projects {
		for i := 0; i < 2; i++ {
			if err := k.ensureWorkspaceNamespace(ctx, p); err != nil {
				t.Fatal(err)
			}
		}
		ns := workspaceNamespace(p)
		if ns == "" || ns == k.cfg.CoreNamespace || strings.HasPrefix(ns, "hm-prj-") {
			t.Fatal("unsafe namespace", ns)
		}
		quota := objects["/api/v1/namespaces/"+ns+"/resourcequotas/workspace-quota"]
		hard := quota["spec"].(map[string]any)["hard"].(map[string]any)
		if hard["pods"] != nil || hard["limits.memory"] == nil || hard["limits.cpu"] == nil || hard["requests.storage"] == nil {
			t.Fatal("unexpected worker namespace quota", hard)
		}
		binding := objects["/apis/rbac.authorization.k8s.io/v1/namespaces/"+ns+"/rolebindings/workbench-runtime"]
		if binding["roleRef"].(map[string]any)["name"] != "harbormaster-workspace-runtime" {
			t.Fatal("unexpected role")
		}
		account := objects["/api/v1/namespaces/"+ns+"/serviceaccounts/"+k.cfg.ServiceAccount]
		if account["automountServiceAccountToken"] != false {
			t.Fatal("worker gets API credentials")
		}
		policy := objects["/apis/networking.k8s.io/v1/namespaces/"+ns+"/networkpolicies/workspace-project-egress"]["spec"].(map[string]any)
		if policy["podSelector"].(map[string]any)["matchLabels"].(map[string]any)["workbench.project"] != p {
			t.Fatal("shared worker selector")
		}
		for _, rule := range policy["egress"].([]any) {
			for _, v := range rule.(map[string]any)["to"].([]any) {
				peer := v.(map[string]any)
				labels := peer["podSelector"].(map[string]any)["matchLabels"].(map[string]any)
				if labels["workbench.project"] != "default" || labels["workbench.role"] == nil || peer["namespaceSelector"] == nil {
					t.Fatal("unrestricted shared peer")
				}
			}
		}
	}
	if fake.namespaceCreates != 16 {
		t.Fatal("not idempotent", fake.namespaceCreates)
	}
	restarted := &Kubernetes{cfg: k.cfg, apiHTTP: k.apiHTTP}
	namespaces, err := restarted.runtimeNamespaces(ctx)
	if err != nil || len(namespaces) != len(k.cfg.ProjectNamespaces)+2 {
		t.Fatal("restart lost namespaces", namespaces, err)
	}
	labels := map[string]any{"workbench.deployment": k.cfg.Deployment, "workbench.workspace": "ws_private", "workbench.project": projects[0], "workbench.generation": "gen_private", "workbench.home": "home_private"}
	fake.resources[workspaceNamespace(projects[0])+"/ws_private"] = map[string]any{"metadata": map[string]any{"name": k.name("ws_private"), "namespace": workspaceNamespace(projects[0]), "labels": labels, "generation": 1}, "spec": map[string]any{"operatingMode": "Running"}, "status": map[string]any{"conditions": []any{map[string]any{"type": "Ready", "status": "True", "observedGeneration": 1}}}}
	ns := workspaceNamespace(projects[0])
	if _, err := restarted.find(ctx, "ws_private"); err != nil {
		t.Fatal("cold workspace discovery", err)
	}
	fake.requests = nil
	if _, err := restarted.find(ctx, "ws_private"); err != nil {
		t.Fatal("warm workspace lookup", err)
	}
	if len(fake.requests) != 3 || !strings.HasPrefix(fake.requests[0], k.collection(ns)+"?") || !strings.Contains(fake.requests[1], "fieldSelector=metadata.name%3D"+ns) || !strings.HasSuffix(fake.requests[2], "/namespaces/"+ns+"/rolebindings/workbench-runtime") {
		t.Fatalf("warm workspace lookup searched unrelated namespaces: %v", fake.requests)
	}
	verify := func() *httptest.ResponseRecorder {
		b, _ := json.Marshal(map[string]string{"token": protocol.Grant(k.cfg.GrantSecret, "ws_private", "gen_private", "inference"), "audience": "inference"})
		r := httptest.NewRequest("POST", "/v1/grants/verify", strings.NewReader(string(b)))
		w := httptest.NewRecorder()
		restarted.verify(w, r)
		return w
	}
	if got := verify(); got.Code != 200 || !strings.Contains(got.Body.String(), projects[0]) {
		t.Fatal("dynamic workspace grant rejected after restart", got.Code, got.Body)
	}
	fake.requests = nil
	if got := verify(); got.Code != 200 {
		t.Fatal("warm grant rejected", got.Code, got.Body)
	}
	if len(fake.requests) != 4 || !strings.HasPrefix(fake.requests[0], k.collection(ns)+"?") || !strings.Contains(fake.requests[1], "fieldSelector=metadata.name%3D"+ns) {
		t.Fatalf("warm grant looked outside the workspace namespace: %v", fake.requests)
	}
	labels["workbench.generation"] = "gen_replacement"
	if got := verify(); got.Code != 403 {
		t.Fatal("cached grant authorized a different generation", got.Code, got.Body)
	}
	labels["workbench.generation"] = "gen_private"
	labels["workbench.project"] = projects[1]
	if got := verify(); got.Code != 403 {
		t.Fatal("cross-project grant accepted", got.Code, got.Body)
	}
	labels["workbench.project"] = projects[0]
	delete(labels, "workbench.home")
	if got := verify(); got.Code != 403 {
		t.Fatal("grant accepted without home ownership", got.Code, got.Body)
	}
	labels["workbench.home"] = "home_private"
	partialPath := "/apis/rbac.authorization.k8s.io/v1/namespaces/" + workspaceNamespace(projects[1]) + "/rolebindings/workbench-runtime"
	binding := objects[partialPath]
	delete(objects, partialPath)
	if discovered, err := restarted.runtimeNamespaces(ctx); err != nil || len(discovered) != len(namespaces)-1 {
		t.Fatal("partial provisioning blocked healthy namespaces", discovered, err)
	}
	objects[partialPath] = binding
	for _, id := range []string{"default", "kube-system", "prj_bad", "../default"} {
		if err := k.ensureWorkspaceNamespace(ctx, id); err == nil {
			t.Fatal("unsafe project accepted", id)
		}
	}
	objects["/api/v1/namespaces/"+ns]["metadata"].(map[string]any)["labels"].(map[string]any)["workbench.project"] = projects[1]
	if _, err := restarted.find(ctx, "ws_private"); err == nil {
		t.Fatal("cached route accepted namespace ownership drift")
	}
	if err := k.ensureWorkspaceNamespace(ctx, projects[0]); err == nil {
		t.Fatal("foreign namespace adopted")
	}
	if _, err := restarted.runtimeNamespaces(ctx); err == nil {
		t.Fatal("foreign namespace discovered")
	}
}

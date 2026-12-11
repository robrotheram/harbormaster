package kubernetes

import (
	"agent-workbench/internal/testutil"
	"context"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
)

func TestApplicationNamespaceProvisioningRetriesAndRejectsForeignOwnership(t *testing.T) {
	k, fake := kubeProvider(t)
	k.cfg.ProvisionProjectNamespaces = true
	objects := fake.provisionNamespaces(k)
	fake.registryUnavailable = true
	project := "prj_" + strings.Repeat("a", 32)
	ns := shared.ProjectNamespace(project)
	if _, err := k.EnsureProjectNamespace(context.Background(), project); err == nil {
		t.Fatal("registry outage hidden")
	}
	if fake.namespaceCreates != 4 {
		t.Fatal("unexpected partial provisioning", fake.namespaceCreates)
	}
	fake.registryUnavailable = false
	for i := 0; i < 2; i++ {
		got, err := k.EnsureProjectNamespace(context.Background(), project)
		if err != nil || got != ns {
			t.Fatal(got, err)
		}
	}
	policy := objects["/apis/networking.k8s.io/v1/namespaces/"+ns+"/networkpolicies/application-isolation"]
	if rules := policy["spec"].(map[string]any)["egress"].([]any); len(rules) != 2 {
		t.Fatal("unexpected application egress", rules)
	}
	if fake.namespaceCreates != 6 {
		t.Fatal("retry duplicated resources", fake.namespaceCreates)
	}
	other := "prj_" + strings.Repeat("b", 32)
	got, err := k.EnsureProjectNamespace(context.Background(), other)
	if err != nil || got == ns || fake.namespaceCreates != 12 {
		t.Fatal("projects share a namespace", got, err, fake.namespaceCreates)
	}
	// A deleted namespace must not be silently adopted or recreated mid-deletion.
	objects["/api/v1/namespaces/"+ns]["metadata"].(map[string]any)["deletionTimestamp"] = "2026-11-15T00:00:00Z"
	if _, err = k.EnsureProjectNamespace(context.Background(), project); err == nil {
		t.Fatal("terminating namespace accepted")
	}
	foreign := "prj_" + strings.Repeat("c", 32)
	foreignNS := shared.ProjectNamespace(foreign)
	objects["/api/v1/namespaces/"+foreignNS] = map[string]any{"apiVersion": "v1", "kind": "Namespace", "metadata": map[string]any{"name": foreignNS, "labels": map[string]any{"owner": "another-application"}}}
	if _, err = k.EnsureProjectNamespace(context.Background(), foreign); err == nil || fake.namespaceCreates != 12 {
		t.Fatal("foreign namespace adopted", err)
	}
	for _, invalid := range []string{"default", "harbormaster", "kube-system", "../harbor", strings.Repeat("x", 128)} {
		if _, err = k.EnsureProjectNamespace(context.Background(), invalid); err == nil {
			t.Fatal("unsafe namespace admitted", invalid)
		}
	}
	// Owned resource drift is reported instead of overwriting deployment policy.
	quota := objects["/api/v1/namespaces/"+got+"/resourcequotas/application-quota"]
	quota["spec"].(map[string]any)["hard"].(map[string]any)["pods"] = "999"
	if _, err = k.EnsureProjectNamespace(context.Background(), other); err == nil {
		t.Fatal("quota drift ignored")
	}
}

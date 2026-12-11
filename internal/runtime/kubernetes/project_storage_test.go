package kubernetes

import (
	"agent-workbench/internal/testutil"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestProjectClaimRequiresOwnedRWXInWorkerNamespace(t *testing.T) {
	k, _ := kubeProvider(t)
	project := "prj_0123456789abcdef0123456789abcdef"
	namespace := workspaceNamespace(project)
	k.cfg.ProjectStorageClass = "shared-class"
	k.cfg.ProvisionWorkspaceNamespaces = true
	labels := map[string]string{"workbench.deployment": k.cfg.Deployment, "workbench.project": project}
	spec := map[string]any{"storageClassName": "shared-class", "accessModes": []string{"ReadWriteMany"}, "volumeMode": "Filesystem"}
	claim := map[string]any{"metadata": map[string]any{"uid": "project-claim-uid", "labels": labels}, "spec": spec}
	k.apiHTTP.Transport = testutil.RoundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path != "/api/v1/namespaces/"+namespace+"/persistentvolumeclaims/"+projectClaimName || r.Method != "GET" {
			t.Fatalf("unexpected claim lookup %s", r.URL.Path)
		}
		body, _ := json.Marshal(claim)
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(string(body)))}, nil
	})
	if uid, err := k.projectClaim(t.Context(), project, "other-namespace"); err != nil || uid != "" {
		t.Fatal(uid, err)
	}
	if uid, err := k.projectClaim(t.Context(), project, namespace); err != nil || uid != "project-claim-uid" {
		t.Fatal(uid, err)
	}
	spec["accessModes"] = []string{"ReadWriteOncePod"}
	if _, err := k.projectClaim(t.Context(), project, namespace); err == nil {
		t.Fatal("accepted private worker claim")
	}
	spec["accessModes"] = []string{"ReadWriteMany"}
	labels["workbench.project"] = "another_project"
	if _, err := k.projectClaim(t.Context(), project, namespace); err == nil {
		t.Fatal("accepted a different project's claim")
	}
}

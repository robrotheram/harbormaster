package kubernetes

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"agent-workbench/internal/testutil"
)

func TestProjectReviewReader(t *testing.T) {
	k, _ := kubeProvider(t)
	project := "prj_" + strings.Repeat("a", 32)
	ns := workspaceNamespace(project)
	k.cfg.ProjectNamespaces[project] = ns
	k.cfg.ProvisionWorkspaceNamespaces = true
	k.cfg.ProjectStorageClass = "shared"
	token := strings.Repeat("x", 32)
	policy := readerPolicy(k.cfg.CoreNamespace)
	uid := "uid1"
	k.apiHTTP.Transport = testutil.RoundTripFunc(func(r *http.Request) (*http.Response, error) {
		var result any
		switch r.URL.Path {
		case "/apis/networking.k8s.io/v1/namespaces/" + ns + "/networkpolicies":
			policies := k.workspacePolicies(project)
			policies["review-reader"] = policy
			items := []any{}
			for name, spec := range policies {
				items = append(items, map[string]any{"metadata": map[string]string{"name": name}, "spec": spec})
			}
			result = map[string]any{"items": items}
		case "/api/v1/namespaces/" + ns + "/persistentvolumeclaims/" + projectClaimName:
			result = map[string]any{"metadata": map[string]any{"uid": uid, "labels": map[string]string{"workbench.project": project, "workbench.deployment": k.cfg.Deployment}}, "spec": map[string]any{"storageClassName": "shared", "accessModes": []string{"ReadWriteMany"}}}
		case "/api/v1/namespaces/" + ns + "/secrets/review-reader":
			result = map[string]any{"metadata": map[string]any{"labels": map[string]string{"workbench.project": project, "workbench.project-claim": "uid1"}}, "data": map[string][]byte{"token": []byte(token)}}
		default:
			t.Fatalf("unexpected lookup %s", r.URL)
		}
		data, _ := json.Marshal(result)
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(string(data)))}, nil
	})
	calls := 0
	k.agentHTTP.Transport = testutil.RoundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		body, _ := io.ReadAll(r.Body)
		if r.URL.Host != "review-reader."+ns+".svc:8080" || r.Header.Get("Authorization") != "Bearer "+token || strings.Contains(string(body), "example.org") {
			t.Fatal("unsafe reader request")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"review":{}}`))}, nil
	})
	check := func(action string, want int) {
		t.Helper()
		body := `{"action":"repository","checkout":"work_one","repositories":[{"name":"app","remote":"https://example.org/source"}],"query":{"review":{"action":"` + action + `"}}}`
		req := httptest.NewRequest("POST", "/v1/projects/"+project+"/checkout", strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+k.cfg.Token)
		w := httptest.NewRecorder()
		k.Handler().ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s %d %s", action, w.Code, w.Body)
		}
	}
	check("approval-preview", 404)
	k.cfg.ReviewProjects = map[string]bool{project: true}
	check("status", 404)
	check("approval-preview", 200)
	uid = "replaced"
	check("approval-preview", 503)
	uid = "uid1"
	policy["egress"] = []any{map[string]any{}}
	check("approval-preview", 503)
	if calls != 1 {
		t.Fatal(calls)
	}
}

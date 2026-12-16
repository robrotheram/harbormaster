package kubernetes

import (
	"agent-workbench/internal/runtime/controllerclient"
	"agent-workbench/internal/runtime/internal/contracttest"
	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/testutil"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"agent-workbench/internal/shared"
)

type fakeKubernetes struct {
	t                   *testing.T
	namespaceObjects    map[string]map[string]any
	namespaceCreates    int
	registryUnavailable bool
	mu                  sync.Mutex
	resources           map[string]map[string]any
	secrets             map[string]map[string]any
	creates             int
	requests            []string
	extraNetworkPolicy  map[string]any
	failResumeOnce      bool
}

func (f *fakeKubernetes) serve(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	if r.Header.Get("Authorization") != "Bearer kube-service-token" {
		w.WriteHeader(401)
		return
	}
	f.requests = append(f.requests, r.URL.RequestURI())
	if f.namespaceObjects != nil {
		f.serveNamespace(w, r)
		return
	}
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	if len(parts) < 5 {
		w.WriteHeader(404)
		return
	}
	namespace := ""
	for i, v := range parts {
		if v == "namespaces" && i+1 < len(parts) {
			namespace = parts[i+1]
		}
	}
	key := namespace + "/" + parts[len(parts)-1]
	if strings.Contains(r.URL.Path, "/persistentvolumeclaims") {
		items := []any{}
		for key, b := range f.resources {
			if strings.HasPrefix(key, namespace+"/") {
				labels := b["metadata"].(map[string]any)["labels"]
				items = append(items, map[string]any{"metadata": map[string]any{"labels": labels}, "spec": map[string]any{"storageClassName": "test-rwop", "accessModes": []string{"ReadWriteOncePod"}}})
			}
		}
		shared.JSON(w, 200, map[string]any{"items": items})
		return
	}
	if strings.Contains(r.URL.Path, "/networkpolicies") {
		project := "proj_one"
		if namespace == "project-two" {
			project = "proj_two"
		}
		items := []any{}
		for name, spec := range projectPolicies(project, project, "harbormaster", false) {
			items = append(items, map[string]any{"metadata": map[string]string{"name": name}, "spec": spec})
		}
		if f.extraNetworkPolicy != nil {
			items = append(items, map[string]any{"metadata": map[string]string{"name": "additional-policy"}, "spec": f.extraNetworkPolicy})
		}
		shared.JSON(w, 200, map[string]any{"items": items})
		return
	}
	if strings.Contains(r.URL.Path, "/secrets") {
		if r.Method == "GET" {
			if s, ok := f.secrets[key]; ok {
				shared.JSON(w, 200, s)
			} else {
				w.WriteHeader(404)
			}
			return
		}
		var body map[string]any
		json.NewDecoder(r.Body).Decode(&body)
		if r.Method == "PATCH" {
			current, ok := f.secrets[key]
			if !ok {
				w.WriteHeader(404)
				return
			}
			metadata := current["metadata"].(map[string]any)
			patch := body["metadata"].(map[string]any)
			if metadata["resourceVersion"] != patch["resourceVersion"] {
				w.WriteHeader(409)
				return
			}
			for label, value := range patch["labels"].(map[string]any) {
				metadata["labels"].(map[string]any)[label] = value
			}
			metadata["resourceVersion"] = "2"
			current["data"] = body["data"]
			shared.JSON(w, 200, current)
			return
		}
		body["metadata"].(map[string]any)["resourceVersion"] = "1"
		name := body["metadata"].(map[string]any)["name"].(string)
		f.secrets[namespace+"/"+name] = body
		shared.JSON(w, 201, body)
		return
	}
	if strings.HasSuffix(r.URL.Path, "/sandboxes") {
		if r.Method == "GET" {
			items := []any{}
			selector := r.URL.Query().Get("labelSelector")
			for key, body := range f.resources {
				if !strings.HasPrefix(key, namespace+"/") {
					continue
				}
				labels := body["metadata"].(map[string]any)["labels"].(map[string]any)
				if selector != "" && !strings.Contains(selector, "workbench.workspace="+labels["workbench.workspace"].(string)) {
					continue
				}
				items = append(items, body)
			}
			shared.JSON(w, 200, map[string]any{"items": items})
			return
		}
		var body map[string]any
		json.NewDecoder(r.Body).Decode(&body)
		meta := body["metadata"].(map[string]any)
		meta["generation"] = float64(1)
		meta["resourceVersion"] = "1"
		body["status"] = map[string]any{"conditions": []any{map[string]any{"type": "Ready", "status": "True", "observedGeneration": float64(1)}}}
		f.resources[namespace+"/"+meta["name"].(string)] = body
		f.creates++
		shared.JSON(w, 201, body)
		return
	}
	if r.Method == "PATCH" {
		body, ok := f.resources[key]
		if !ok {
			w.WriteHeader(404)
			return
		}
		var patch map[string]any
		json.NewDecoder(r.Body).Decode(&patch)
		mode := patch["spec"].(map[string]any)["operatingMode"].(string)
		meta := body["metadata"].(map[string]any)
		if update, ok := patch["metadata"].(map[string]any); ok {
			if f.failResumeOnce {
				f.failResumeOnce = false
				w.WriteHeader(503)
				return
			}
			if update["resourceVersion"] != meta["resourceVersion"] {
				w.WriteHeader(409)
				return
			}
			for label, value := range update["labels"].(map[string]any) {
				meta["labels"].(map[string]any)[label] = value
			}
		}
		body["spec"].(map[string]any)["operatingMode"] = mode
		generation := meta["generation"].(float64) + 1
		meta["generation"] = generation
		condition := "Ready"
		if mode == "Suspended" {
			condition = "Suspended"
		}
		body["status"] = map[string]any{"conditions": []any{map[string]any{"type": condition, "status": "True", "observedGeneration": generation}}}
		shared.JSON(w, 200, body)
		return
	}
	w.WriteHeader(404)
}

// Use the same authenticated API fixture with an initially empty set of
// provisioned namespace objects. Synchronous requests let the test inject drift.
func (f *fakeKubernetes) provisionNamespaces(k *Kubernetes) map[string]map[string]any {
	f.namespaceObjects = map[string]map[string]any{}
	k.apiHTTP.Transport = testutil.RoundTripFunc(func(r *http.Request) (*http.Response, error) {
		w := httptest.NewRecorder()
		f.serve(w, r)
		return w.Result(), nil
	})
	return f.namespaceObjects
}

func (f *fakeKubernetes) serveNamespace(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path
	switch {
	case r.Method == "GET" && path == "/api/v1/namespaces/harbormaster/secrets/harbormaster-registry":
		if f.registryUnavailable {
			w.WriteHeader(503)
			return
		}
		shared.JSON(w, 200, map[string]any{"type": "kubernetes.io/dockerconfigjson", "data": map[string]string{".dockerconfigjson": "e30="}})
	case r.Method == "GET" && path == "/api/v1/namespaces":
		if !strings.Contains(r.URL.Query().Get("labelSelector"), "harbormaster.io/purpose=workspace") {
			f.t.Error("unscoped namespace discovery")
			w.WriteHeader(400)
			return
		}
		items := []any{}
		for _, obj := range f.namespaceObjects {
			if obj["kind"] != "Namespace" {
				continue
			}
			name := obj["metadata"].(map[string]any)["name"].(string)
			if field := r.URL.Query().Get("fieldSelector"); field == "" || field == "metadata.name="+name {
				items = append(items, obj)
			}
		}
		shared.JSON(w, 200, map[string]any{"items": items})
	case r.Method == "GET" && strings.HasSuffix(path, "/sandboxes"):
		items := []any{}
		for _, obj := range f.resources {
			ns := obj["metadata"].(map[string]any)["namespace"].(string)
			if strings.HasSuffix(path, "/namespaces/"+ns+"/sandboxes") {
				items = append(items, obj)
			}
		}
		shared.JSON(w, 200, map[string]any{"items": items})
	case r.Method == "GET" && strings.HasSuffix(path, "/networkpolicies"):
		items := []any{}
		for key, obj := range f.namespaceObjects {
			if strings.HasPrefix(key, path+"/") {
				items = append(items, obj)
			}
		}
		shared.JSON(w, 200, map[string]any{"items": items})
	case r.Method == "GET":
		obj, ok := f.namespaceObjects[path]
		if !ok {
			w.WriteHeader(404)
			return
		}
		shared.JSON(w, 200, obj)
	case r.Method == "POST":
		var obj map[string]any
		if json.NewDecoder(r.Body).Decode(&obj) != nil {
			w.WriteHeader(400)
			return
		}
		if obj["kind"] == "Sandbox" || obj["kind"] == "Pod" {
			f.t.Error("provisioning attempted to create compute")
			w.WriteHeader(403)
			return
		}
		key := path + "/" + obj["metadata"].(map[string]any)["name"].(string)
		if f.namespaceObjects[key] != nil {
			w.WriteHeader(409)
			return
		}
		f.namespaceObjects[key] = obj
		f.namespaceCreates++
		shared.JSON(w, 201, obj)
	default:
		f.t.Errorf("unexpected namespace request %s %s", r.Method, path)
		w.WriteHeader(405)
	}
}

func kubeProvider(t *testing.T) (*Kubernetes, *fakeKubernetes) {
	t.Helper()
	fake := &fakeKubernetes{t: t, resources: map[string]map[string]any{}, secrets: map[string]map[string]any{}}
	server := httptest.NewTLSServer(http.HandlerFunc(fake.serve))
	t.Cleanup(server.Close)
	ca := testutil.CAFile(t, server.Certificate())
	c := KubernetesConfig{APIURL: server.URL, APIToken: "kube-service-token", CAFile: ca, Token: strings.Repeat("a", 32), GatewayServiceToken: strings.Repeat("b", 32), GrantSecret: strings.Repeat("c", 32), Deployment: "test", Image: "nexus.invalid/workspace@sha256:" + strings.Repeat("a", 64), RuntimeClass: "kata", StorageClass: "test-rwop", ServiceAccount: "workspace", InferenceURL: "http://inference:8080", BrokerURL: "http://broker:8080", ProjectNamespaces: map[string]string{"proj_one": "project-one", "proj_two": "project-two"}}
	k, err := NewKubernetes(c)
	if err != nil {
		t.Fatal(err)
	}
	k.agentHTTP = &http.Client{Transport: testutil.RoundTripFunc(func(r *http.Request) (*http.Response, error) {
		if !strings.HasSuffix(r.URL.Host, ".project-one.svc:8080") {
			t.Error("workspace route escaped project namespace")
		}
		body := `{"ready":true}`
		if r.URL.Path == "/v1/activity" {
			b, _ := json.Marshal(shared.Activity{Known: true, LastActivity: time.Now().UTC()})
			body = string(b)
		}
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	return k, fake
}

func TestKubernetesWorkspaceTransportBoundsIdleConnections(t *testing.T) {
	fixture, _ := kubeProvider(t)
	k, err := NewKubernetes(fixture.cfg)
	if err != nil {
		t.Fatal(err)
	}
	transport := k.agentHTTP.Transport.(*http.Transport)
	if transport.MaxIdleConns <= 0 || transport.IdleConnTimeout <= 0 {
		t.Fatal("workspace connections require an aggregate idle limit and idle expiry")
	}
}

func TestWorkerMemoryRequest(t *testing.T) {
	k, _ := kubeProvider(t)
	if k.cfg.MemoryRequestBytes != k.cfg.MemoryLimit || k.cfg.MemoryLimit == 0 {
		t.Fatal("default reservation must match the worker limit")
	}
	for _, request := range []int64{-1, k.cfg.MemoryLimit + 1} {
		cfg := k.cfg
		cfg.MemoryRequestBytes = request
		if _, err := NewKubernetes(cfg); err == nil {
			t.Fatalf("accepted request of %d bytes", request)
		}
	}
	for _, raw := range []string{"0", "-1", "512Mi", "1073741825"} {
		t.Setenv("WORKSPACE_MEMORY_BYTES", "1073741824")
		t.Setenv("KUBERNETES_WORKER_MEMORY_REQUEST_BYTES", raw)
		if _, err := KubernetesConfigFromEnv(); err == nil || !strings.Contains(err.Error(), "KUBERNETES_WORKER_MEMORY_REQUEST_BYTES") {
			t.Fatalf("request %q: %v", raw, err)
		}
	}
}

func TestKubernetesFixedSandboxOwnershipPersistenceAndObservedReadiness(t *testing.T) {
	k, fake := kubeProvider(t)
	k.cfg.CPURequestMillis = 500
	k.cfg.MemoryRequestBytes = 512 << 20
	k.cfg.CodexModel = "test-codex"
	k.cfg.ClaudeModel = "test-claude"
	ctx := context.Background()
	spec := protocol.WorkspaceSpec{ProjectID: "proj_one", HomeID: "home_one", AgentKind: "t3"}
	o, err := k.StartConfigured(ctx, "ws_test", spec)
	if err != nil || !o.Ready {
		t.Fatalf("start: %+v %v", o, err)
	}
	if o.IsolationStatus != "unverified" || o.NetworkStatus != "unverified" {
		t.Fatal("configuration was treated as security evidence")
	}
	body := fake.resources["project-one/test-ws-test"]
	pod := body["spec"].(map[string]any)["podTemplate"].(map[string]any)["spec"].(map[string]any)
	container := pod["containers"].([]any)[0].(map[string]any)
	resources := container["resources"].(map[string]any)
	if resources["requests"].(map[string]any)["cpu"] != "500m" || resources["limits"].(map[string]any)["cpu"] != "1" {
		t.Fatal("CPU request override changed the limit or was ignored", resources)
	}
	if resources["requests"].(map[string]any)["memory"] != "536870912" || resources["limits"].(map[string]any)["memory"] != "1073741824" {
		t.Fatal("memory request override changed the limit or was ignored", resources)
	}
	models := map[string]string{}
	for _, entry := range container["env"].([]any) {
		v := entry.(map[string]any)
		if value, ok := v["value"].(string); ok {
			models[v["name"].(string)] = value
		}
	}
	if models["CODEX_MODEL"] != "test-codex" || models["CLAUDE_MODEL"] != "test-claude" {
		t.Fatal("provider model configuration missing")
	}
	if pod["runtimeClassName"] != "kata" || pod["automountServiceAccountToken"] != false || pod["serviceAccountName"] != "workspace" {
		t.Fatal("sandbox policy weakened")
	}
	for _, request := range fake.requests {
		if strings.Contains(request, "/pods") || strings.Contains(request, "/exec") {
			t.Fatal("custom Pod/exec API used instead of Agent Sandbox")
		}
	}
	contracttest.RejectOwnershipChanges(t, spec, func(changed protocol.WorkspaceSpec) bool {
		_, err := k.StartConfigured(ctx, "ws_test", changed)
		return err == nil
	})
	if err = k.Stop(ctx, "ws_test"); err != nil {
		t.Fatal(err)
	}
	originalGrant := body["metadata"].(map[string]any)["labels"].(map[string]any)["workbench.generation"].(string)
	o, err = k.Inspect(ctx, "ws_test")
	if err != nil || o.Running {
		t.Fatal("observed suspension not retained")
	}
	fake.failResumeOnce = true
	if _, err = k.StartConfigured(ctx, "ws_test", spec); err == nil {
		t.Fatal("failed resume reported success")
	}
	staged := fake.secrets["project-one/test-ws-test-grant"]["metadata"].(map[string]any)["labels"].(map[string]any)["workbench.grant-generation"]
	if _, err = k.StartConfigured(ctx, "ws_test", spec); err != nil {
		t.Fatal(err)
	}
	if fake.creates != 1 || len(fake.secrets) != 1 {
		t.Fatal("resume duplicated sandbox identity or private state")
	}
	labels := body["metadata"].(map[string]any)["labels"].(map[string]any)
	rotated, _ := labels["workbench.grant-generation"].(string)
	if rotated == "" || rotated != staged || rotated == originalGrant || labels["workbench.generation"] != originalGrant {
		t.Fatal("resume did not rotate grant independently of the disk fence")
	}
	contracttest.RejectedGrant(t, k.Handler(), k.cfg.GatewayServiceToken, protocol.Grant(k.cfg.GrantSecret, "ws_test", originalGrant, "inference"))
	if _, err := k.findGrantWorkspace(ctx, protocol.Grant(k.cfg.GrantSecret, "ws_test", rotated, "inference"), "inference"); err != nil {
		t.Fatal("rotated grant rejected", err)
	}
	if _, err := k.StartConfigured(ctx, "ws_test", spec); err != nil || labels["workbench.grant-generation"] != rotated {
		t.Fatal("idempotent start rotated a live grant", err)
	}
	k.cfg.RequireVerified = true
	contracttest.RequireVerifiedStart(t, k.Handler(), k.cfg.Token, spec)
}

func TestKubernetesReportsOnlyCurrentSchedulingFailure(t *testing.T) {
	k, fake := kubeProvider(t)
	spec := protocol.WorkspaceSpec{ProjectID: "proj_one", HomeID: "home_one", AgentKind: "t3"}
	if _, err := k.StartConfigured(t.Context(), "ws_test", spec); err != nil {
		t.Fatal(err)
	}
	fake.mu.Lock()
	body := fake.resources["project-one/test-ws-test"]
	body["metadata"].(map[string]any)["generation"] = float64(2)
	condition := map[string]any{"type": "PodScheduled", "status": "False", "reason": "Unschedulable", "observedGeneration": float64(1)}
	body["status"] = map[string]any{"conditions": []any{condition}}
	fake.mu.Unlock()
	o, err := k.Inspect(t.Context(), "ws_test")
	if err != nil || !o.Running || o.Ready || o.StartupReason != "" {
		t.Fatalf("stale condition affected observation: %+v %v", o, err)
	}
	fake.mu.Lock()
	condition["observedGeneration"] = float64(2)
	fake.mu.Unlock()
	o, err = k.Inspect(t.Context(), "ws_test")
	if err != nil || !o.Running || o.Ready || o.StartupReason != workspaceUnschedulable {
		t.Fatalf("scheduling failure lost: %+v %v", o, err)
	}
}

func TestKubernetesDeniesUnprovisionedProjectAndUnsupportedBranchBeforeCreation(t *testing.T) {
	k, fake := kubeProvider(t)
	for _, s := range []protocol.WorkspaceSpec{{ProjectID: "proj_missing", HomeID: "home_one"}, {ProjectID: "proj_one", HomeID: "home_one", ParentID: "ws_other"}, {ProjectID: "proj_one", HomeID: "home_one", AgentKind: "hermes"}} {
		if _, err := k.StartConfigured(context.Background(), "ws_test", s); err == nil {
			t.Fatal("unsupported claim accepted")
		}
	}
	if len(fake.requests) != 0 {
		t.Fatal("denied claim touched Kubernetes state")
	}
}

func TestProjectAllowlistPolicyPersistenceAndOwnership(t *testing.T) {
	k, f := kubeProvider(t)
	ctx := context.Background()
	k.cfg.ProjectAllowlists = map[string][]string{"proj_one": {"github.com:443"}}
	spec := protocol.WorkspaceSpec{ProjectID: "proj_one", HomeID: "home_one", AgentKind: "t3"}
	if _, err := k.StartConfigured(ctx, "ws_test", spec); err != nil {
		t.Fatal(err)
	}
	if err := k.ApplyNetwork(ctx, "ws_test", shared.ConnectionPolicy{Mode: "allowlist", Destinations: []string{"evil.invalid:443"}}); err == nil {
		t.Fatal("project ceiling bypass")
	}
	if err := k.ApplyNetwork(ctx, "ws_test", shared.ConnectionPolicy{Mode: "open"}); err == nil {
		t.Fatal("open accepted")
	}
	p := shared.ConnectionPolicy{Mode: "allowlist", Destinations: []string{"github.com:443"}}
	if err := k.ApplyNetwork(ctx, "ws_test", p); err != nil {
		t.Fatal(err)
	}
	// The first resume adds a grant generation. The next rotates an existing one.
	for range 2 {
		if err := k.Stop(ctx, "ws_test"); err != nil {
			t.Fatal(err)
		}
		if _, err := k.StartConfigured(ctx, "ws_test", spec); err != nil {
			t.Fatal(err)
		}
		r, err := k.find(ctx, "ws_test")
		if err != nil {
			t.Fatal(err)
		}
		got, err := k.readPolicy(ctx, r)
		if err != nil || !got.Allows("github.com:443") {
			t.Fatalf("policy lost on resume: %+v %v", got, err)
		}
		if err := k.ApplyNetwork(ctx, "ws_test", p); err != nil {
			t.Fatalf("reapply policy after resume: %v", err)
		}
	}
	// A worker can gain a project checkout after its network policy was saved.
	f.resources["project-one/test-ws-test"]["metadata"].(map[string]any)["labels"].(map[string]any)["workbench.project-claim"] = "project-claim-uid"
	r, err := k.find(ctx, "ws_test")
	if err != nil {
		t.Fatal(err)
	}
	if got, err := k.readPolicy(ctx, r); err != nil || !got.Allows("github.com:443") {
		t.Fatalf("policy lost on checkout adoption: %+v %v", got, err)
	}
	if err := k.ApplyNetwork(ctx, "ws_test", p); err != nil {
		t.Fatalf("reapply policy after checkout adoption: %v", err)
	}
	policyLabels := f.secrets["project-one/test-ws-test-network"]["metadata"].(map[string]any)["labels"].(map[string]any)
	if policyLabels["workbench.project-claim"] != "project-claim-uid" {
		t.Fatal("policy did not acquire the project claim label")
	}
	policyLabels["workbench.project-claim"] = "foreign-claim"
	if _, err := k.readPolicy(ctx, r); err == nil || k.ApplyNetwork(ctx, "ws_test", p) == nil {
		t.Fatal("conflicting claim accepted")
	}
	policyLabels["workbench.project-claim"] = "project-claim-uid"
	policyLabels["workbench.home"] = "home_other"
	if _, err = k.readPolicy(ctx, r); err == nil {
		t.Fatal("foreign policy accepted")
	}
	if err := k.ApplyNetwork(ctx, "ws_test", p); err == nil {
		t.Fatal("foreign policy overwritten")
	}
}

func TestNetworkEvidenceRejectsAdditivePolicy(t *testing.T) {
	k, _ := kubeProvider(t)
	k.apiHTTP = &http.Client{Transport: testutil.RoundTripFunc(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"items":[{"metadata":{"name":"allow-everything"},"spec":{}}]}`)), Header: http.Header{}}, nil
	})}
	if err := k.networkEvidence(context.Background(), "project-one", "proj_one"); err == nil {
		t.Fatal("additive policy accepted")
	}
}

func TestSandboxQuotaAndAdmissionDenialsDoNotCreateWorkspace(t *testing.T) {
	for _, code := range []int{403, 409, 422, 429} {
		t.Run(http.StatusText(code), func(t *testing.T) {
			k, f := kubeProvider(t)
			original := k.apiHTTP.Transport
			k.apiHTTP.Transport = testutil.RoundTripFunc(func(r *http.Request) (*http.Response, error) {
				if r.Method == "POST" && strings.HasSuffix(r.URL.Path, "/sandboxes") {
					return &http.Response{StatusCode: code, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(`{}`))}, nil
				}
				return original.RoundTrip(r)
			})
			if _, err := k.StartConfigured(context.Background(), "ws_test", protocol.WorkspaceSpec{ProjectID: "proj_one", HomeID: "home_one"}); err == nil {
				t.Fatal("denial ignored")
			}
			if f.creates != 0 {
				t.Fatal("workspace created after denial")
			}
		})
	}
}
func TestStorageEvidenceRejectsForeignHomeAndWeakenedFence(t *testing.T) {
	k, _ := kubeProvider(t)
	var r kubeResource
	r.Metadata.Namespace = "project-one"
	r.Metadata.Labels = map[string]string{"workbench.workspace": "ws_test", "workbench.project": "proj_one", "workbench.home": "home_one", "workbench.deployment": "test", "workbench.generation": "gen_one"}
	for _, home := range []string{"home_other", "home_one"} {
		labels := map[string]string{}
		for a, b := range r.Metadata.Labels {
			labels[a] = b
		}
		labels["workbench.home"] = home
		mode := "ReadWriteOncePod"
		if home == "home_one" {
			mode = "ReadWriteOnce"
		}
		b, _ := json.Marshal(map[string]any{"items": []any{map[string]any{"metadata": map[string]any{"labels": labels}, "spec": map[string]any{"storageClassName": "test-rwop", "accessModes": []string{mode}}}}})
		k.apiHTTP = &http.Client{Transport: testutil.RoundTripFunc(func(*http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(string(b)))}, nil
		})}
		if err := k.storageEvidence(context.Background(), r); err == nil {
			t.Fatal("storage ownership/fence bypass")
		}
	}
}

func TestForceStopDoesNotCallGuest(t *testing.T) {
	k, _ := kubeProvider(t)
	spec := protocol.WorkspaceSpec{ProjectID: "proj_one", HomeID: "home_one", AgentKind: "t3"}
	if _, err := k.StartConfigured(t.Context(), "ws_force", spec); err != nil {
		t.Fatal(err)
	}
	k.agentHTTP = &http.Client{Transport: testutil.RoundTripFunc(func(r *http.Request) (*http.Response, error) {
		t.Errorf("forced stop contacted guest: %s", r.URL.Path)
		return nil, fmt.Errorf("guest unresponsive")
	})}
	if failure := k.forceStopWorkspace(t.Context(), "ws_force"); failure != nil {
		t.Fatalf("forced stop failed: %+v", failure)
	}
	resource, err := k.find(t.Context(), "ws_force")
	if err != nil || !sandboxSuspended(resource) || sandboxReady(resource) {
		t.Fatalf("sandbox suspension not confirmed: %v", err)
	}
}

func TestWorkerImageUpdateRequiresSuspensionAndPreservesTemplate(t *testing.T) {
	k, fake := kubeProvider(t)
	server := httptest.NewServer(k.Handler())
	defer server.Close()
	client := controllerclient.NewClient(server.URL, k.cfg.Token)
	spec := protocol.WorkspaceSpec{ProjectID: "proj_one", HomeID: "home_one", AgentKind: "codex"}
	ctx := t.Context()
	if _, err := client.StartConfigured(ctx, "ws_test", spec); err != nil {
		t.Fatal(err)
	}
	old := k.cfg.Image
	k.cfg.Image = "nexus.invalid/workspace@sha256:" + strings.Repeat("b", 64)
	o, err := client.Inspect(ctx, "ws_test")
	if err != nil || o.WorkerImage == nil || o.WorkerImage.Current != old || o.WorkerImage.Target != k.cfg.Image {
		t.Fatal("missing available image", o, err)
	}
	spec.UpdateImage = true
	if _, err = client.StartConfigured(ctx, "ws_test", spec); err == nil {
		t.Fatal("changed image of running Sandbox")
	}
	if err = client.Stop(ctx, "ws_test"); err != nil {
		t.Fatal(err)
	}
	spec.UpdateImage = false
	if _, err = client.StartConfigured(ctx, "ws_test", spec); err == nil {
		t.Fatal("changed image without consent")
	}
	spec.UpdateImage = true
	// Capture the final Sandbox patch. The API double handles grant staging and
	// all preflight reads, and deliberately refuses the image write.
	var patch jsonPatch
	transport := k.apiHTTP.Transport
	k.apiHTTP.Transport = testutil.RoundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Content-Type") == "application/json-patch+json" {
			if err := json.NewDecoder(r.Body).Decode(&patch); err != nil {
				return nil, err
			}
			return &http.Response{StatusCode: 409, Body: io.NopCloser(strings.NewReader(""))}, nil
		}
		return transport.RoundTrip(r)
	})
	if _, err = client.StartConfigured(ctx, "ws_test", spec); err == nil {
		t.Fatal("reported success after a version conflict")
	}
	staged := fake.secrets["project-one/test-ws-test-grant"]["metadata"].(map[string]any)["labels"].(map[string]any)["workbench.grant-generation"]
	want := jsonPatch{
		{"op": "test", "path": "/metadata/resourceVersion", "value": "1"},
		{"op": "replace", "path": "/spec/podTemplate/spec/containers/0/image", "value": k.cfg.Image},
		{"op": "add", "path": "/metadata/labels/workbench.grant-generation", "value": staged},
		{"op": "add", "path": "/spec/podTemplate/metadata/labels/workbench.grant-generation", "value": staged},
		{"op": "replace", "path": "/spec/operatingMode", "value": "Running"},
	}
	if staged == nil || !reflect.DeepEqual(patch, want) {
		t.Fatalf("unexpected update: %+v", patch)
	}
	o, err = client.Inspect(ctx, "ws_test")
	if err != nil || o.Running || o.WorkerImage.Current != old || fake.creates != 1 {
		t.Fatalf("failed update changed worker: %+v %v", o, err)
	}
}

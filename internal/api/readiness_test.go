package api

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"testing"

	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/workspacesvc"
)

type readinessRuntime struct {
	*embeddedRuntime
	caps            protocol.RuntimeCapability
	err, inspectErr error
	reads           int
}

func (rt *readinessRuntime) Capabilities(context.Context) (protocol.RuntimeCapability, error) {
	rt.reads++
	return rt.caps, rt.err
}
func (rt *readinessRuntime) Inspect(ctx context.Context, id string) (shared.Observation, error) {
	rt.reads++
	if rt.inspectErr != nil {
		return shared.Observation{}, rt.inspectErr
	}
	return rt.embeddedRuntime.Inspect(ctx, id)
}

func TestStartReadinessIsReadOnlyAndProjectScoped(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	ws := create(t, s, "readiness")
	probe := &readinessRuntime{embeddedRuntime: rt, caps: protocol.RuntimeCapability{SchemaVersion: 1, NetworkModes: []string{"blocked"}, Resources: protocol.ResourceLimits{CPUCores: ws.CPULimit, MemoryBytes: ws.MemoryLimitBytes}}}
	s.Runtime = probe
	s.cfg.ProjectTokens = map[string]string{"own-project": "default", "foreign-project": "foreign"}
	path := "/v1/workspaces/" + ws.ID + "/start-readiness"
	if got := domainRequest(t, s, "foreign-project", "GET", path, ""); got.Code != 404 {
		t.Fatalf("cross-project readiness: %d", got.Code)
	}
	if probe.reads != 0 {
		t.Fatal("unauthorized request contacted runtime")
	}
	before, _ := s.Store.Workspace(context.Background(), ws.ID)
	for i := 0; i < 2; i++ {
		response := domainRequest(t, s, "own-project", "GET", path, "")
		var out workspacesvc.StartReadiness
		if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &out) != nil || !out.CanStart || out.ProjectID != ws.ProjectID || out.WorkspaceID != ws.ID || out.CheckedAt.IsZero() {
			t.Fatalf("readiness: %d %s", response.Code, response.Body)
		}
		if response.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("readiness must not be cached")
		}
	}
	after, _ := s.Store.Workspace(context.Background(), ws.ID)
	if !reflect.DeepEqual(before, after) || rt.starts != 0 {
		t.Fatal("readiness changed metadata or started compute")
	}
	// Capacity can change after a successful check. The real start must still reject it.
	s.cfg.Limits.CPU = ws.CPULimit / 2
	checkStatus(t, request(t, s, "POST", "/v1/workspaces/"+ws.ID+"/start", `{"idempotency_key":"after-readiness"}`), 429)
	if rt.starts != 0 {
		t.Fatal("quota refusal started compute")
	}
}

func TestStartReadinessBlockers(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, code string
		configure  func(*Server, *readinessRuntime, *shared.Workspace)
	}{
		{"old controller", "RUNTIME_CAPABILITIES_INCOMPATIBLE", func(s *Server, rt *readinessRuntime, w *shared.Workspace) {
			rt.err = protocol.ErrCapabilitiesIncompatible
		}},
		{"legacy schema", "RUNTIME_CAPABILITIES_INCOMPATIBLE", func(s *Server, rt *readinessRuntime, w *shared.Workspace) { rt.caps.SchemaVersion = 0 }},
		{"offline", "RUNTIME_UNAVAILABLE", func(s *Server, rt *readinessRuntime, w *shared.Workspace) {
			rt.err = errors.New("private-host-token-must-not-leak")
			rt.inspectErr = rt.err
		}},
		{"allocation", "RESOURCE_LIMIT_UNAVAILABLE", func(s *Server, rt *readinessRuntime, w *shared.Workspace) { rt.caps.Resources.MemoryBytes *= 2 }},
		{"network", "NETWORK_POLICY_UNAVAILABLE", func(s *Server, rt *readinessRuntime, w *shared.Workspace) {
			rt.caps.NetworkModes = []string{"allowlist"}
		}},
		{"capacity", "QUOTA_EXCEEDED", func(s *Server, rt *readinessRuntime, w *shared.Workspace) {
			s.cfg.Limits.Memory = w.MemoryLimitBytes / 2
		}},
		{"profile", "INVALID_CONNECTION_PROFILE", func(s *Server, rt *readinessRuntime, w *shared.Workspace) { w.ConnectionProfileID = "missing-profile" }},
		{"hermes", "HERMES_SETUP_REQUIRED", func(s *Server, rt *readinessRuntime, w *shared.Workspace) { w.AgentKind = "hermes" }},
		{"branch", "BRANCH_SEED_UNAVAILABLE", func(s *Server, rt *readinessRuntime, w *shared.Workspace) { w.ParentID = "ws_parent" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, rt := setup(t)
			ws := create(t, s, "readiness")
			probe := &readinessRuntime{embeddedRuntime: rt, caps: protocol.RuntimeCapability{SchemaVersion: 1, NetworkModes: []string{"blocked"}, Resources: protocol.ResourceLimits{CPUCores: ws.CPULimit, MemoryBytes: ws.MemoryLimitBytes}}}
			s.Runtime = probe
			tc.configure(s, probe, &ws)
			before, _ := s.Store.Workspace(context.Background(), ws.ID)
			out := s.Service.StartReadiness(context.Background(), ws)
			payload, _ := json.Marshal(out)
			if out.CanStart {
				t.Fatalf("unsafe readiness: %s", payload)
			}
			found := false
			for _, check := range out.Checks {
				if check.Code == tc.code && check.Status != "passed" {
					found = true
				}
			}
			if !found {
				t.Fatalf("missing %s: %s", tc.code, payload)
			}
			after, _ := s.Store.Workspace(context.Background(), ws.ID)
			if !reflect.DeepEqual(before, after) || rt.starts != 0 {
				t.Fatal("blocked readiness changed state")
			}
			for _, check := range out.Checks {
				if check.Message == "private-host-token-must-not-leak" {
					t.Fatal("raw runtime error exposed")
				}
			}
		})
	}
}

func TestStartRejectsIncompatibleControllers(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name    string
		version int
		err     error
	}{
		{"unavailable capabilities", 1, protocol.ErrCapabilitiesIncompatible},
		{"legacy schema", 0, nil},
		{"future schema", 2, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, rt := setup(t)
			ws := create(t, s, "unsupported-controller")
			caps, _ := rt.Capabilities(t.Context())
			caps.SchemaVersion = tc.version
			s.Runtime = &readinessRuntime{embeddedRuntime: rt, caps: caps, err: tc.err}
			got := request(t, s, "POST", "/v1/workspaces/"+ws.ID+"/start", `{"idempotency_key":"incompatible"}`)
			var out shared.APIError
			if got.Code != 503 || json.Unmarshal(got.Body.Bytes(), &out) != nil || out.Code != "RUNTIME_CAPABILITIES_INCOMPATIBLE" {
				t.Fatalf("startup error: %d %s", got.Code, got.Body)
			}
			saved, err := s.Store.Workspace(t.Context(), ws.ID)
			if err != nil || saved.State != "STOPPED" || rt.starts != 0 {
				t.Fatalf("controller reserved or allocated compute: %s %d %v", saved.State, rt.starts, err)
			}
		})
	}
}

func TestWorkerSoftLimitsWarnButAllowStart(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	first, second, third := create(t, s, "first"), create(t, s, "second"), create(t, s, "third")
	s.Runtime = &readinessRuntime{embeddedRuntime: rt, caps: protocol.RuntimeCapability{SchemaVersion: 1, NetworkModes: []string{"blocked"}, Resources: protocol.ResourceLimits{CPUCores: first.CPULimit, MemoryBytes: first.MemoryLimitBytes}}}
	const project = "/v1/projects/default/worker-limit"
	const global = "/v1/worker-limit"
	for _, path := range []string{project, global} {
		checkStatus(t, request(t, s, "POST", path, `{"soft_limit":1}`), 200)
	}
	start := func(w shared.Workspace) {
		t.Helper()
		checkStatus(t, request(t, s, "POST", "/v1/workspaces/"+w.ID+"/start", `{"idempotency_key":"start"}`), 200)
	}
	warnings := func(w shared.Workspace, want ...string) {
		t.Helper()
		out := s.Service.StartReadiness(t.Context(), w)
		var got []string
		for _, check := range out.Checks {
			if check.Status == "warning" {
				got = append(got, check.Code)
			}
		}
		if !out.CanStart || !reflect.DeepEqual(got, want) {
			t.Fatalf("want warnings %v, got %+v", want, out)
		}
	}
	batch, _ := json.Marshal(map[string][]string{"workspace_ids": {first.ID, first.ID, second.ID}})
	response := request(t, s, "POST", "/v1/worker-limit/check", string(batch))
	var preview struct {
		Projects map[string]int
		Global   int
	}
	if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &preview) != nil || preview.Global != 1 || preview.Projects["default"] != 1 {
		t.Fatal(response.Code, response.Body)
	}
	s.cfg.ProjectTokens = map[string]string{"foreign-token": "other"}
	checkStatus(t, domainRequest(t, s, "foreign-token", "POST", "/v1/worker-limit/check", string(batch)), 404)
	warnings(first)
	start(first)
	warnings(second, "PROJECT_WORKER_SOFT_LIMIT", "GLOBAL_WORKER_SOFT_LIMIT")
	start(second)
	checkStatus(t, request(t, s, "POST", project, `{"soft_limit":0}`), 200)
	warnings(third, "GLOBAL_WORKER_SOFT_LIMIT")
	checkStatus(t, request(t, s, "POST", global, `{"soft_limit":0}`), 200)
	warnings(third)
	start(third)
	for _, path := range []string{project, global} {
		got := request(t, s, "GET", path, "")
		var limit shared.WorkerLimit
		if got.Code != 200 || json.Unmarshal(got.Body.Bytes(), &limit) != nil || limit.Running != 3 || limit.SoftLimit != 0 {
			t.Fatal(got.Code, got.Body)
		}
	}
}

func TestWorkerLimitAccessAndValidation(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	const owner = "owner@example.com"
	created := humanRequest(t, s, owner, "POST", "/v1/projects", `{"name":"Workers","idempotency_key":"worker-limit-test"}`)
	var p shared.Project
	if created.Code != 201 || json.Unmarshal(created.Body.Bytes(), &p) != nil {
		t.Fatal(created.Code, created.Body)
	}
	path := "/v1/projects/" + p.ID + "/worker-limit"
	for _, bad := range []string{`{}`, `{"soft_limit":null}`, `{"soft_limit":-1}`, `{"soft_limit":1.2}`, `{"soft_limit":2147483648}`} {
		checkStatus(t, humanRequest(t, s, owner, "POST", path, bad), 400)
	}
	const body = `{"soft_limit":7}`
	checkStatus(t, humanRequest(t, s, owner, "POST", path, body), 200)
	checkStatus(t, humanRequest(t, s, owner, "GET", path, ""), 200)
	checkStatus(t, humanRequest(t, s, "other@example.com", "POST", path, body), 403)
	checkStatus(t, humanRequest(t, s, owner, "POST", "/v1/worker-limit", body), 403)
	checkStatus(t, humanRequest(t, s, owner, "GET", "/v1/worker-limit", ""), 403)
	checkStatus(t, request(t, s, "POST", "/v1/projects/missing/worker-limit", body), 404)
}

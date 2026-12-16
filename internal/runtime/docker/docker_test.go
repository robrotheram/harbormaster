package docker

import (
	"agent-workbench/internal/runtime/internal/contracttest"
	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/testutil"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeEngine struct {
	mu                  sync.Mutex
	created, running    bool
	createCount         int
	removed             int
	addressPoolFull     bool
	spec                map[string]any
	installer           map[string]any
	installs            int
	cached, failInstall bool
	runtime, network    string
}

func (f *fakeEngine) handler(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	path := strings.TrimPrefix(r.URL.Path, "/v1.47")
	w.Header().Set("Content-Type", "application/json")
	switch {
	case r.Method == "GET" && strings.HasPrefix(path, "/networks/"):
		http.Error(w, "missing", 404)
	case r.Method == "POST" && path == "/networks/create":
		if f.addressPoolFull {
			w.WriteHeader(500)
			io.WriteString(w, `{"message":"all predefined address pools have been fully subnetted"}`)
			return
		}
		var b struct {
			Name     string
			Internal bool
		}
		json.NewDecoder(r.Body).Decode(&b)
		if b.Internal {
			f.network = b.Name
		}
		io.WriteString(w, `{"Id":"network"}`)
	case r.Method == "POST" && strings.HasSuffix(path, "/connect"):
		w.WriteHeader(200)
	case r.Method == "GET" && strings.HasPrefix(path, "/volumes/"):
		http.Error(w, "missing", 404)
	case r.Method == "POST" && path == "/volumes/create":
		var in struct {
			Name, Driver       string
			Labels, DriverOpts map[string]string
		}
		json.NewDecoder(r.Body).Decode(&in)
		json.NewEncoder(w).Encode(volumeInfo{Name: in.Name, Driver: in.Driver, Labels: in.Labels, Options: in.DriverOpts})
	case r.Method == "DELETE" && strings.HasPrefix(path, "/containers/"):
		if f.running || r.URL.RawQuery != "" {
			http.Error(w, "unsafe removal", 409)
			return
		}
		f.created = false
		f.removed++
		w.WriteHeader(204)
	case r.Method == "HEAD" && path == "/containers/container/archive":
		if !f.cached {
			w.WriteHeader(404)
		}
	case r.Method == "POST" && path == "/containers/create" && r.URL.RawQuery == "":
		f.installs++
		json.NewDecoder(r.Body).Decode(&f.installer)
		io.WriteString(w, `{"Id":"installer"}`)
	case r.Method == "POST" && path == "/containers/installer/start":
		w.WriteHeader(204)
	case r.Method == "POST" && path == "/containers/installer/wait":
		f.cached = !f.failInstall
		io.WriteString(w, `{"StatusCode":0}`)
	case r.Method == "POST" && path == "/containers/create":
		f.created = true
		f.createCount++
		json.NewDecoder(r.Body).Decode(&f.spec)
		f.runtime = f.spec["HostConfig"].(map[string]any)["Runtime"].(string)
		w.WriteHeader(201)
		io.WriteString(w, `{"Id":"container"}`)
	case r.Method == "POST" && strings.HasSuffix(path, "/start"):
		f.running = true
		w.WriteHeader(204)
	case r.Method == "POST" && strings.HasSuffix(path, "/stop"):
		f.running = false
		w.WriteHeader(204)
	case r.Method == "GET" && path == "/containers/json":
		if !f.running {
			io.WriteString(w, `[]`)
			return
		}
		shared.JSON(w, 200, []any{map[string]any{"Id": "container", "Labels": f.spec["Labels"]}})
	case r.Method == "GET" && strings.Contains(path, "/stats"):
		io.WriteString(w, `{"memory_stats":{"usage":1024}}`)
	case r.Method == "GET" && strings.HasSuffix(path, "/json"):
		if path == "/containers/self/json" || path == "/containers/inference/json" || path == "/containers/broker/json" || path == "/containers/egress/json" {
			shared.JSON(w, 200, map[string]any{"Id": strings.Split(path, "/")[2], "NetworkSettings": map[string]any{"Networks": map[string]any{}}})
			return
		}
		if !f.created {
			http.Error(w, "missing", 404)
			return
		}
		shared.JSON(w, 200, map[string]any{"Id": "container", "Image": "sha256:worker", "State": map[string]bool{"Running": f.running}, "Config": map[string]any{"Labels": f.spec["Labels"], "Env": f.spec["Env"]}, "HostConfig": map[string]string{"Runtime": f.runtime}, "NetworkSettings": map[string]any{"Networks": map[string]any{f.network: map[string]string{"IPAddress": "172.30.0.9"}}}})
	default:
		http.Error(w, "unexpected", 500)
	}
}
func controller(t *testing.T, require bool) (*Controller, *fakeEngine) {
	t.Helper()
	engine := &fakeEngine{}
	server := httptest.NewServer(http.HandlerFunc(engine.handler))
	t.Cleanup(server.Close)
	cfg := ControllerConfig{Token: strings.Repeat("c", 32), GatewayServiceToken: strings.Repeat("g", 32), GrantSecret: strings.Repeat("s", 32), Deployment: "testawb", Image: "fixed-workspace:dev", RuntimeType: "docker", SelfContainer: "self", InferenceContainer: "inference", BrokerContainer: "broker", Model: "fixture", RequireVerified: require}
	c, e := NewController(&Docker{HTTP: server.Client(), Base: server.URL + "/v1.47"}, cfg)
	if e != nil {
		t.Fatal(e)
	}
	c.agentHTTP = &http.Client{Transport: testutil.RoundTripFunc(func(r *http.Request) (*http.Response, error) {
		var body string
		if r.URL.Path == "/v1/activity" {
			b, _ := json.Marshal(shared.Activity{Known: true, LastActivity: time.Now().UTC()})
			body = string(b)
		} else {
			body = `{"ready":true}`
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{}}, nil
	})}
	return c, engine
}
func controllerRequest(c *Controller, method, path, token, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	w := httptest.NewRecorder()
	c.Handler().ServeHTTP(w, r)
	return w
}
func TestStartReportsAddressPoolExhaustionAndCanRetry(t *testing.T) {
	c, engine := controller(t, false)
	engine.addressPoolFull = true
	start := "/v1/workspaces/ws_test/start"
	body := `{"home_id":"home_test"}`
	if got := controllerRequest(c, "POST", start, c.cfg.Token, body); got.Code != 503 ||
		!strings.Contains(got.Body.String(), protocol.DockerAddressPoolExhausted) {
		t.Fatal(got.Code, got.Body)
	}
	engine.mu.Lock()
	engine.addressPoolFull = false
	engine.mu.Unlock()
	if got := controllerRequest(c, "POST", start, c.cfg.Token, body); got.Code != 200 {
		t.Fatal("retry failed:", got.Code, got.Body)
	}
}

func TestFixedExecutionProfileAndGrantRevocation(t *testing.T) {
	c, engine := controller(t, false)
	if r := controllerRequest(c, "POST", "/v1/workspaces/ws_test/start", "", ""); r.Code != 401 {
		t.Fatal("unauthorized start")
	}
	if r := controllerRequest(c, "POST", "/v1/workspaces/ws_test/start", c.cfg.Token, `{"home_id":"home_test"}`); r.Code != 200 {
		t.Fatalf("start: %d %s", r.Code, r.Body)
	}
	host := engine.spec["HostConfig"].(map[string]any)
	if host["Runtime"] != "runc" || host["ReadonlyRootfs"] != true || host["NetworkMode"] != "testawb-ws_test" || host["Init"] != true {
		t.Fatal("fixed execution profile lost")
	}
	if engine.spec["Image"] != "fixed-workspace:dev" {
		t.Fatal("image override accepted")
	}
	if host["Privileged"] == true || host["Binds"] != nil {
		t.Fatal("host access exposed")
	}
	if !bytes.Contains(mustJSON(host["Dns"]), []byte("127.0.0.1")) {
		t.Fatal("external DNS fallback enabled")
	}
	labels := engine.spec["Labels"].(map[string]any)
	token := protocol.Grant(c.cfg.GrantSecret, "ws_test", labels["workbench.generation"].(string), "inference")
	body := `{"token":"` + token + `","audience":"inference"}`
	wrong := `{"token":"` + token + `","audience":"broker"}`
	if r := controllerRequest(c, "POST", "/v1/grants/verify", c.cfg.GatewayServiceToken, wrong); r.Code != 403 {
		t.Fatal("inference grant accepted for the broker")
	}
	if r := controllerRequest(c, "POST", "/v1/grants/verify", c.cfg.GatewayServiceToken, body); r.Code != 200 || !strings.Contains(r.Body.String(), "local-operator") {
		t.Fatal("grant verification failed")
	}
	if r := controllerRequest(c, "POST", "/v1/workspaces/ws_test/stop", c.cfg.Token, ""); r.Code != 200 {
		t.Fatal("stop failed")
	}
	contracttest.RejectedGrant(t, c.Handler(), c.cfg.GatewayServiceToken, token)
}
func mustJSON(v any) []byte { b, _ := json.Marshal(v); return b }

func TestUnreachableRunningWorkerRequestsNetworkRepair(t *testing.T) {
	c, _ := controller(t, false)
	const path = "/v1/workspaces/ws_test"
	if w := controllerRequest(c, "POST", path+"/start", c.cfg.Token, `{"home_id":"home_test"}`); w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
	for _, reachable := range []bool{false, true} {
		c.agentHTTP.Transport = testutil.RoundTripFunc(func(r *http.Request) (*http.Response, error) {
			deadline, ok := r.Context().Deadline()
			if !ok || time.Until(deadline) > 3*time.Second {
				t.Error("unbounded activity probe")
			}
			if !reachable {
				return nil, io.ErrUnexpectedEOF
			}
			return &http.Response{StatusCode: 503, Body: io.NopCloser(strings.NewReader(""))}, nil
		})
		w := controllerRequest(c, "GET", path, c.cfg.Token, "")
		var o shared.Observation
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &o) != nil || o.Ready || !o.Running ||
			(o.StartupReason == protocol.WorkspaceNetworkUnreachable) == reachable {
			t.Fatal(reachable, w.Code, w.Body)
		}
	}
}

func TestVMRequiredModeFailsBeforeAllocation(t *testing.T) {
	c, engine := controller(t, true)
	contracttest.RequireVerifiedStart(t, c.Handler(), c.cfg.Token, protocol.WorkspaceSpec{HomeID: "home_test"})
	if engine.created {
		t.Fatal("verified mode fell back to ordinary Docker")
	}
}
func TestSecureGateAlsoBlocksExistingRuntime(t *testing.T) {
	c, engine := controller(t, false)
	if r := controllerRequest(c, "POST", "/v1/workspaces/ws_test/start", c.cfg.Token, `{"home_id":"home_test"}`); r.Code != 200 {
		t.Fatal("setup failed")
	}
	c.cfg.RequireVerified = true
	r := controllerRequest(c, "GET", "/v1/workspaces/ws_test", c.cfg.Token, "")
	var observed shared.Observation
	if json.Unmarshal(r.Body.Bytes(), &observed) != nil || observed.Ready {
		t.Fatal("existing runtime bypassed secure mode")
	}
	labels := engine.spec["Labels"].(map[string]any)
	token := protocol.Grant(c.cfg.GrantSecret, "ws_test", labels["workbench.generation"].(string), "inference")
	r = controllerRequest(c, "POST", "/v1/grants/verify", c.cfg.GatewayServiceToken, `{"token":"`+token+`","audience":"inference"}`)
	if r.Code != 503 {
		t.Fatal("existing grant bypassed secure mode")
	}
}
func TestDockerRejectsLegacyKataRuntime(t *testing.T) {
	c, engine := controller(t, false)
	cfg := c.cfg
	cfg.RuntimeType = "kata"
	if _, err := NewController(c.Docker, cfg); err == nil {
		t.Fatal("legacy Kata configuration accepted")
	}

	if r := controllerRequest(c, "POST", "/v1/workspaces/ws_test/start", c.cfg.Token, `{"home_id":"home_test"}`); r.Code != 200 || engine.runtime != "runc" {
		t.Fatal("Docker workspace did not start with runc")
	}
	engine.runtime = "io.containerd.kata.v2"
	engine.running = false
	if r := controllerRequest(c, "POST", "/v1/workspaces/ws_test/start", c.cfg.Token, `{"home_id":"home_test"}`); r.Code != 503 || engine.running || engine.createCount != 1 {
		t.Fatal("legacy Kata workspace was started or replaced")
	}
}
func TestEmptyControllerCredentialsRejected(t *testing.T) {
	c, _ := controller(t, false)
	if _, e := NewController(c.Docker, ControllerConfig{}); e == nil {
		t.Fatal("empty credentials accepted")
	}
}

func TestOpenNetworkIsExplicitAndRestrictiveTransitionNeedsStop(t *testing.T) {
	c, engine := controller(t, false)
	c.cfg.EgressContainer = "egress"
	r := controllerRequest(c, "POST", "/v1/workspaces/ws_open/start", c.cfg.Token, `{"home_id":"home_open","connection_mode":"open"}`)
	if r.Code != 200 {
		t.Fatal(r.Code, r.Body)
	}
	host := engine.spec["HostConfig"].(map[string]any)
	if len(host["Dns"].([]any)) != 0 {
		t.Fatal("open profile still blocks DNS")
	}
	endpoints := engine.spec["NetworkingConfig"].(map[string]any)["EndpointsConfig"].(map[string]any)
	if len(endpoints) != 2 || endpoints["testawb-ws_open-internet"] == nil {
		t.Fatal("open network not attached")
	}
	r = controllerRequest(c, "POST", "/v1/workspaces/ws_open/network-policy", c.cfg.Token, `{"connections":{"mode":"blocked","destinations":[]}}`)
	if r.Code != 409 {
		t.Fatal("claimed restriction while direct internet still attached")
	}
	r = controllerRequest(c, "POST", "/v1/workspaces/ws_open/network-policy", c.cfg.Token, `{"connections":{"mode":"open","destinations":[]}}`)
	if r.Code != 200 {
		t.Fatal(r.Code, r.Body)
	}
}

func TestRetiredToolConfigUpgradeRefreshesOnlyStoppedContainers(t *testing.T) {
	c, engine := controller(t, false)
	request := func(action string) {
		t.Helper()
		body := ""
		if action == "start" {
			body = `{"home_id":"home_test"}`
		}
		response := controllerRequest(c, "POST", "/v1/workspaces/ws_test/"+action, c.cfg.Token, body)
		if response.Code != 200 {
			t.Fatal(action, response.Code, response.Body.String())
		}
	}

	request("start")
	oldMounts := engine.spec["HostConfig"].(map[string]any)["Mounts"]
	engine.spec["Env"] = append(engine.spec["Env"].([]any), "WORKSPACE_MCPS=[]")
	request("start")
	if engine.removed != 0 {
		t.Fatal("replaced a running workspace")
	}

	request("stop")
	request("start")
	if engine.removed != 1 || engine.createCount != 2 {
		t.Fatal("stopped workspace did not receive current configuration")
	}
	if !bytes.Equal(mustJSON(oldMounts), mustJSON(engine.spec["HostConfig"].(map[string]any)["Mounts"])) {
		t.Fatal("upgrade changed the persistent volume")
	}
	for _, env := range engine.spec["Env"].([]any) {
		if strings.HasPrefix(env.(string), "WORKSPACE_MCPS=") {
			t.Fatal("replacement retained the retired tool configuration")
		}
	}

	previousGrant := engine.spec["Labels"].(map[string]any)["workbench.generation"]
	request("stop")
	request("start")
	if engine.removed != 2 || engine.createCount != 3 || previousGrant == engine.spec["Labels"].(map[string]any)["workbench.generation"] {
		t.Fatal("stopped workspace reused its previous grant")
	}
}

func TestTaskImageSelection(t *testing.T) {
	for _, tc := range []struct{ template, image, provider string }{
		{protocol.CodexTaskTemplate, "shared-task", "codex"},
		{protocol.ClaudeTaskTemplate, "shared-task", "claude"},
		{protocol.DevelopmentTemplate, "fixed-workspace:dev", ""},
	} {
		t.Run(tc.template, func(t *testing.T) {
			c, engine := controller(t, false)
			c.cfg.TaskImage = "shared-task"
			spec := protocol.WorkspaceSpec{HomeID: "home_test", AgentKind: "codex", TemplateID: tc.template}
			if _, err := c.start(t.Context(), "ws_test", spec); err != nil {
				t.Fatal(err)
			}
			engine.mu.Lock()
			defer engine.mu.Unlock()
			if engine.spec["Image"] != tc.image || !slices.Contains(engine.spec["Env"].([]any), any("WORKSPACE_AGENT="+tc.provider)) {
				t.Fatal("wrong worker image or default provider")
			}
			if tc.provider == "" {
				if engine.installs != 0 {
					t.Fatal("full image started a download")
				}
				return
			}
			installer := engine.installer
			if engine.installs != 1 || installer["Image"] != "sha256:worker" || !slices.Equal(installer["Env"].([]any), []any{"WORKSPACE_AGENT=" + tc.provider}) {
				t.Fatal("initializer must only receive the selected provider and exact worker image")
			}
			if !slices.Equal(installer["Entrypoint"].([]any), []any{"/usr/local/bin/service", "install-provider"}) {
				t.Fatal("initializer must use the worker executable")
			}
			mounts := installer["HostConfig"].(map[string]any)["Mounts"].([]any)
			if len(mounts) != 1 || mounts[0].(map[string]any)["ReadOnly"] != false {
				t.Fatal("initializer should only mount its writable cache")
			}
			workerMounts := engine.spec["HostConfig"].(map[string]any)["Mounts"].([]any)
			cache := workerMounts[1].(map[string]any)
			if cache["ReadOnly"] != true || cache["Source"] != c.providerVolume(tc.provider) || cache["Source"] != mounts[0].(map[string]any)["Source"] {
				t.Fatal("worker should mount the matching provider cache read-only")
			}
		})
	}
}

func TestTaskImageCacheAndFailure(t *testing.T) {
	for _, cached := range []bool{true, false} {
		c, engine := controller(t, false)
		c.cfg.TaskImage = "shared-task"
		engine.cached, engine.failInstall = cached, true
		spec := protocol.WorkspaceSpec{HomeID: "home_test", TemplateID: protocol.CodexTaskTemplate}
		_, err := c.start(t.Context(), "ws_test", spec)
		engine.mu.Lock()
		if cached && (err != nil || engine.installs != 0 || !engine.running) {
			t.Error("cached start contacted the installer or did not start", err)
		}
		if !cached && (err == nil || err.Code != protocol.ProviderInstallFailed || engine.running) {
			t.Error("worker started with incomplete cache or lost the error", err)
		}
		engine.mu.Unlock()
	}
}

func TestTaskImagesRequireConfiguredTemplateAndNoConsole(t *testing.T) {
	c, engine := controller(t, false)
	spec := protocol.WorkspaceSpec{HomeID: "home_test", TemplateID: protocol.ClaudeTaskTemplate}
	if _, err := c.start(t.Context(), "ws_test", spec); err == nil {
		t.Fatal("accepted a missing task image")
	}
	c.cfg.TaskImage = "shared-task"
	spec.ConsoleEnabled = true
	if _, err := c.start(t.Context(), "ws_test", spec); err == nil || engine.created {
		t.Fatal("started an interactive console on a task image")
	}
}

func TestUnrelatedWorkerCanStartWhileAnotherIsLocked(t *testing.T) {
	c, _ := controller(t, false)
	release := c.operations.Lock("ws_busy")
	defer release()
	done := make(chan int, 1)
	go func() {
		done <- controllerRequest(c, "POST", "/v1/workspaces/ws_other/start", c.cfg.Token, `{"home_id":"home_other"}`).Code
	}()
	select {
	case status := <-done:
		if status != 200 {
			t.Fatal(status)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("unrelated start blocked")
	}
}

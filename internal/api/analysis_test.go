package api

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"agent-workbench/internal/runtime/controllerclient"
	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
)

type analysisRuntime struct {
	*embeddedRuntime
	Client *controllerclient.Client
}

func (a analysisRuntime) Agent(ctx context.Context, id, method, path string, body []byte) (int, []byte, error) {
	return a.Client.Agent(ctx, id, method, path, body)
}

func (a analysisRuntime) UploadDataset(ctx context.Context, id, path string, body io.Reader) (int, []byte, error) {
	return a.Client.UploadDataset(ctx, id, path, body)
}

// Use the real dashboard, control-plane and controller boundaries. The
// controller's test backend signals after receiving data while the upload is
// still open, which catches accidental buffering anywhere in that chain.
func TestAnalysisGatewayStreamsAndAuthorizes(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	ws := create(t, s, "data-owner")
	ctx := t.Context()
	if err := s.Store.CreateProject(ctx, shared.Project{ID: "foreign", Name: "Foreign", CreatedAt: s.now()}, "foreign"); err != nil {
		t.Fatal(err)
	}
	cross := shared.Workspace{ID: "ws_foreign", ProjectID: "foreign", HomeID: "home_foreign", AgentKind: "codex", State: "STOPPED", CreatedAt: s.now()}
	if err := s.Store.Create(ctx, cross, "other-worker"); err != nil {
		t.Fatal(err)
	}
	s.cfg.ProjectTokens = map[string]string{"foreign-token": "foreign"}
	started := make(chan string, 1)
	var calls atomic.Int32
	controller := httptest.NewServer(protocol.NewControllerHandler(protocol.Backend{
		Token:  "runtime-token",
		Health: func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) },
		UploadDataset: func(_ context.Context, id, path string, data io.Reader) (int, []byte, *protocol.ControllerError) {
			calls.Add(1)
			if id != ws.ID || path != "/v1/analysis/datasets/upload?name=sensor+data.parquet" {
				return 0, nil, protocol.Failure(400, "BAD_TEST_ROUTE")
			}
			first := make([]byte, 8)
			if _, err := io.ReadFull(data, first); err != nil {
				return 0, nil, protocol.Failure(400, "BAD_TEST_BODY")
			}
			started <- string(first)
			n, err := io.Copy(io.Discard, data)
			if err != nil || n != 4<<20 {
				return 0, nil, protocol.Failure(400, "BAD_TEST_BODY")
			}
			return 201, []byte(`{"dataset_id":"dataset_test"}`), nil
		},
		Agent: func(_ context.Context, id, method, path string, _ io.Reader) (int, []byte, *protocol.ControllerError) {
			calls.Add(1)
			if id == ws.ID && method == "GET" && path == "/v1/analysis/datasets/dataset_test/schema" {
				return 200, []byte(`{"dataset_id":"dataset_test"}`), nil
			}
			if id == ws.ID && method == "GET" && path == "/v1/analysis/artifacts" {
				return 200, []byte(`{"items":[{"artifact_id":"heatmap","title":"Density","type":"geo"}]}`), nil
			}
			if id == ws.ID && method == "POST" && path == "/v1/analysis/artifacts/heatmap/delete" {
				return 200, []byte(`{"deleted":true}`), nil
			}
			return 404, []byte(`{"code":"ANALYSIS_DATA_UNAVAILABLE"}`), nil
		},
	}))
	t.Cleanup(controller.Close)
	s.Runtime = analysisRuntime{rt, controllerclient.NewClient(controller.URL, "runtime-token")}

	for _, test := range []struct {
		method, url, token string
		status             int
	}{
		{"GET", ws.ID + "/analysis/datasets", "", 401},
		{"GET", ws.ID + "/analysis/datasets", "foreign-token", 404},
		{"POST", ws.ID + "/analysis/datasets/upload?name=sensor.csv", "foreign-token", 404},
		{"GET", ws.ID + "/analysis/datasets?project_id=foreign", "control-token", 404},
		{"GET", ws.ID + "/analysis/datasets/a%2Fb/schema", "control-token", 404},
		{"POST", ws.ID + "/analysis/results/upload?name=sensor.csv", "control-token", 404},
		{"GET", ws.ID + "/analysis/artifacts", "foreign-token", 404},
		{"POST", ws.ID + "/analysis/artifacts/heatmap/delete", "foreign-token", 404},
	} {
		r := httptest.NewRequest(test.method, "/v1/workspaces/"+test.url, nil)
		r.Header.Set("Authorization", "Bearer "+test.token)
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		if w.Code != test.status {
			t.Fatalf("%s %s: received %d, want %d (%s)", test.method, test.url, w.Code, test.status, w.Body)
		}
	}
	if calls.Load() != 0 {
		t.Fatal("denied request reached runtime")
	}

	ingress := dashboardIngress(t, s)
	ui := httptest.NewServer(ingress)
	t.Cleanup(ui.Close)
	pipeRead, pipeWrite := io.Pipe()
	defer pipeWrite.Close()
	req, err := http.NewRequestWithContext(ctx, "POST", ui.URL+"/ui-api/workspaces/"+ws.ID+"/analysis/datasets/upload?name=sensor+data.parquet&project_id=default", pipeRead)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("X-Workbench-Request", "1")
	req.Header.Set("Content-Type", "application/octet-stream")
	type uploadResult struct {
		response *http.Response
		err      error
	}
	done := make(chan uploadResult, 1)
	go func() {
		resp, err := ui.Client().Do(req)
		done <- uploadResult{resp, err}
	}()
	if _, err := io.WriteString(pipeWrite, "PAR1test"); err != nil {
		t.Fatal(err)
	}
	select {
	case value := <-started:
		if value != "PAR1test" {
			t.Fatalf("upload bytes changed: %q", value)
		}
	case <-time.After(4 * time.Second):
		t.Fatal("the controller did not receive data before upload completion")
	}
	for range 64 {
		if _, err := io.WriteString(pipeWrite, strings.Repeat("0", 64<<10)); err != nil {
			t.Fatal(err)
		}
	}
	_ = pipeWrite.Close()
	result := <-done
	if result.err != nil {
		t.Fatal(result.err)
	}
	defer result.response.Body.Close()
	var metadata map[string]string
	if result.response.StatusCode != 201 || json.NewDecoder(result.response.Body).Decode(&metadata) != nil || metadata["dataset_id"] != "dataset_test" {
		t.Fatalf("unexpected upload response %d, %v", result.response.StatusCode, metadata)
	}

	for _, tc := range []struct{ method, path, want string }{
		{"GET", "/artifacts", `"artifact_id":"heatmap"`},
		{"POST", "/artifacts/heatmap/delete", `"deleted":true`},
	} {
		req, err := http.NewRequestWithContext(ctx, tc.method, ui.URL+"/ui-api/workspaces/"+ws.ID+"/analysis"+tc.path+"?project_id=default", strings.NewReader("{}"))
		if err != nil {
			t.Fatal(err)
		}
		if tc.method == "POST" {
			req.Header.Set("X-Workbench-Request", "1")
			req.Header.Set("Content-Type", "application/json")
		}
		res, err := ui.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(res.Body)
		res.Body.Close()
		if err != nil || res.StatusCode != 200 || !strings.Contains(string(body), tc.want) {
			t.Fatalf("%s %s: %d %s (%v)", tc.method, tc.path, res.StatusCode, body, err)
		}
	}

	path := "/v1/workspaces/%s/analysis/datasets/dataset_test/schema"
	r := request(t, s, "GET", strings.Replace(path, "%s", ws.ID, 1), "")
	checkStatus(t, r, 200)
	r = request(t, s, "GET", strings.Replace(path, "%s", cross.ID, 1), "")
	checkStatus(t, r, 404)
	r = request(t, s, "POST", "/v1/workspaces/"+ws.ID+"/delete", `{"confirm_id":"`+ws.ID+`"}`)
	checkStatus(t, r, 200)
	r = request(t, s, "GET", strings.Replace(path, "%s", ws.ID, 1), "")
	if r.Code != 404 || calls.Load() != 5 {
		t.Fatalf("deleted worker still routable: %d, controller calls %d", r.Code, calls.Load())
	}
}

type projectUploadRuntime struct {
	*embeddedRuntime
}

func (rt projectUploadRuntime) UploadDataset(ctx context.Context, id, path string, data io.Reader) (int, []byte, error) {
	body, err := io.ReadAll(data)
	if err != nil {
		return 0, nil, err
	}
	return rt.agent(ctx, id, "POST", path, body)
}

func TestProjectDatasetGateway(t *testing.T) {
	s, rt := setup(t)
	rt.projectDir = t.TempDir()
	s.Runtime = projectUploadRuntime{rt}
	engine := filepath.Join(t.TempDir(), "test-engine")
	if err := os.WriteFile(engine, []byte("#!/bin/sh\necho '{\"columns\":[{\"name\":\"x\",\"type\":\"BIGINT\"}],\"rows\":[[4]]}'\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WORKBENCH_ANALYSIS_PYTHON", engine)
	const root = "/v1/projects/default/analysis/datasets"
	checkStatus(t, humanRequest(t, s, "outsider@example.com", "GET", root, ""), 404)
	checkStatus(t, request(t, s, "GET", root+"?project_id=foreign", ""), 404)
	checkStatus(t, request(t, s, "POST", root+"/upload?name=bad.json", "{}"), 400)
	checkStatus(t, request(t, s, "POST", root+"/dataset_example/preview", "{"), 400)
	if rt.starts != 0 {
		t.Fatal("unauthorized or invalid request allocated compute")
	}
	ui := httptest.NewServer(dashboardIngress(t, s))
	t.Cleanup(ui.Close)
	req, err := http.NewRequestWithContext(t.Context(), "POST", ui.URL+"/ui-api/projects/default/analysis/datasets/upload?name=sample.csv&project_id=default", strings.NewReader("x\n4\n"))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("X-Workbench-Request", "1")
	resp, err := ui.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	var saved struct {
		ID string `json:"dataset_id"`
	}
	if err != nil || resp.StatusCode != 201 || json.Unmarshal(body, &saved) != nil || saved.ID == "" {
		t.Fatalf("upload %d %s %v", resp.StatusCode, body, err)
	}
	checkStatus(t, request(t, s, "GET", root+"/"+saved.ID+"/schema", ""), 200)
	if rt.starts != 1 {
		t.Fatal("agent was not reused", rt.starts)
	}
	checkStatus(t, request(t, s, "POST", "/v1/projects/default/members", `{"email":"alice@example.com","role":"member","revision":0,"action":"invite"}`), 200)
	checkStatus(t, humanRequest(t, s, "alice@example.com", "POST", "/v1/projects/default/accept-invitation", `{"revision":1}`), 200)
	list := humanRequest(t, s, "alice@example.com", "GET", root, "")
	checkStatus(t, list, 200)
	if !strings.Contains(list.Body.String(), saved.ID) || rt.starts != 2 {
		t.Fatal("members should use separate workers and share the dataset", list.Body, rt.starts)
	}
	checkStatus(t, humanRequest(t, s, "alice@example.com", "POST", root+"/"+saved.ID+"/preview", "{}"), 200)
}

func TestProjectDatasetsRequireSharedProjectStorage(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	const path = "/v1/projects/default/analysis/datasets"
	res := request(t, s, "GET", path, "")
	checkStatus(t, res, 409)
	if !strings.Contains(res.Body.String(), "PROJECT_DATASETS_UNAVAILABLE") {
		t.Fatal(res.Body)
	}
	s.cfg.SharedWorkspaceID = "ws_shared"
	res = request(t, s, "GET", path, "")
	checkStatus(t, res, 409)
	if rt.starts != 1 || !strings.Contains(res.Body.String(), "PROJECT_ISOLATED_WORKERS_REQUIRED") {
		t.Fatal(res.Body, rt.starts)
	}
}

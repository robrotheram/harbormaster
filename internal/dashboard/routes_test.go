package dashboard

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
)

func TestUIRouteBoundary(t *testing.T) {
	for _, tt := range []struct {
		method, path string
		allowed      bool
	}{
		{"GET", "/projects/project_one/capabilities", true},
		{"GET", "/projects/project_one/files", true},
		{"GET", "/projects/project_one/repositories", true},
		{"POST", "/projects/project_one/repositories", true},
		{"GET", "/projects/project_one/repositories/forge_one/tree", true},
		{"GET", "/projects/project_one/repositories/forge_one/file", true},
		{"POST", "/projects/project_one/repositories/forge_one/file", false},
		{"POST", "/projects/project_one/files", true},
		{"GET", "/projects/project_one/file-versions/pf_one/content", true},
		{"GET", "/projects/project_one/file-versions/pf.one/content", false},
		{"POST", "/projects/project_one/file-versions/pf_one/content", false},
		{"POST", "/projects/project_one/capabilities", false},
		{"GET", "/projects/project_one/capabilities/extra", false},
		{"POST", "/board/work_one/start", true},
		{"GET", "/board/work_one/start", false},
		{"POST", "/board/work_one/start/extra", false},
		{"POST", "/projects/project_one/rename", true},
		{"GET", "/projects/project_one/rename", false},
		{"POST", "/projects/project_one/rename/extra", false},
		{"POST", "/workspaces/ws_one/terminals", true},
		{"POST", "/workspaces/ws_one/terminals/terminal_one/exchange", true},
		{"POST", "/workspaces/ws_one/terminals/terminal_one/close", true},
		{"GET", "/workspaces/ws_one/terminals", false},
		{"POST", "/workspaces/ws_one/terminals/terminal_one/exec", false},
		{"GET", "/subscription", false},
		{"POST", "/subscription", false},
		{"POST", "/subscription/delete", false},
		{"GET", "/subscriptions", true},
		{"POST", "/subscriptions", true},
		{"POST", "/subscriptions/sub_one", true},
		{"POST", "/subscriptions/sub_one/delete", true},
		{"POST", "/workspaces/ws_one/subscription/load", true},
		{"POST", "/workspaces/ws_one/subscription/unload", true},
		{"POST", "/schedules/schedule_one/update", true},
		{"POST", "/schedules/schedule_one/delete", true},
		{"GET", "/schedules/schedule_one/delete", false},
		{"POST", "/schedules/schedule_one/update/extra", false},
		{"POST", "/schedules/schedule_one/unknown", false},
		{"GET", "/workspaces/ws_one/start-readiness", true},
		{"POST", "/workspaces/ws_one/start-readiness", false},
		{"GET", "/workspaces/ws_one/start-readiness/extra", false},
		{"POST", "/connection-profiles/github/delete", true},
		{"GET", "/connection-profiles/github/delete", false},
		{"POST", "/connection-profiles/github/delete/extra", false},
		{"POST", "/connection-profiles/github/unknown", false},
		{"POST", "/projects/p_one/namespace", true},
		{"GET", "/projects/p_one/namespace", false},
		{"POST", "/projects/p_one/namespace/extra", false},
		{"POST", "/projects/p_one/hermes/assistant", true},
		{"GET", "/projects/p_one/hermes/assistant", false},
		{"POST", "/projects/p_one/hermes/assistant/extra", false},
		{"POST", "/projects/p_one/hermes/matrix/start", true},
		{"GET", "/workspaces/ws_one/history/export", true},
		{"GET", "/work-items/work_one/attempts/attempt_one/history", true},
		{"GET", "/projects/project_one/audit-history", true},
		{"POST", "/projects/project_one/audit-history", false},
		{"POST", "/workspaces/ws_one/history/purpose", true},
		{"POST", "/workspaces/ws_one/tasks/task_one/cancel", true},
		{"GET", "/workspaces/ws_one/tasks/task_one/result", true},
		{"POST", "/workspaces/ws_one/tasks/task_one/result", false},
		{"GET", "/workspaces/ws_one/agent/v1/tasks", false},
		{"POST", "/projects/p_one/agent-access", false},
		{"POST", "/workspaces/ws_one/network-policy", false},
		{"POST", "/grants/verify", false},
		{"GET", "/profiles", false},
		{"GET", "/tool-profiles", false},
		{"POST", "/tool-profiles", false},
		{"POST", "/tool-profiles/general", false},
		{"DELETE", "/workspaces", false},
		{"GET", "/projects/../hermes", false},
		{"GET", "/workspaces//logs", false},
		{"GET", "/workspaces/", false},
		{"GET", "workspaces", false},
		{"HEAD", "/workspaces", false},
		{"OPTIONS", "/projects", false},
		{"POST", "/forge-connections/forge_one/issues/12/import", true},
		{"POST", "/forge-connections/forge_one/issues/invalid.id/import", false},
		{"GET", "/work-items/work_one/artifacts/artifact_one/content", true},
		{"GET", "/work-items/work_one/artifacts/invalid.id/content", false},
		{"POST", "/workspaces/ws_one/recipe-jobs/invalid.id/cancel", false},
		{"POST", "/workspaces/ws_one/terminals/invalid.id/close", false},
		{"POST", "/workspaces/ws_one/services/service_one/fetch", false},
	} {
		t.Run(tt.method+tt.path, func(t *testing.T) {
			if got := shared.DashboardBodyLimit(tt.method, tt.path) > 0; got != tt.allowed {
				t.Fatalf("allowed = %v, want %v", got, tt.allowed)
			}
		})
	}
}

func TestAssistantIngressKeepsOperatorAuthority(t *testing.T) {
	calls := 0
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path != "/v1/projects/p_one/hermes/assistant" || r.Method != "POST" || r.Header.Get("Authorization") != "Bearer private-operator" {
			t.Error("assistant request lost its bounded route or authority")
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"id":"ws_one","project_id":"p_one","state":"READY"}`))
	}))
	defer upstream.Close()
	handler := interactiveFixture(t, upstream.URL, "private-operator")
	r := browserRequest("POST", "http://127.0.0.1:8080/ui-api/projects/p_one/hermes/assistant", "http://127.0.0.1:8080", `{"idempotency_key":"assistant-open"}`, nil)
	if w := serveRequest(handler, r); w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}

	if calls != 1 {
		t.Fatalf("untrusted request reached control plane: %d calls", calls)
	}
}

func TestFactoryWorkIngressIsExplicit(t *testing.T) {
	for _, test := range []struct {
		method, path string
		allowed      bool
	}{
		{"GET", "/work-items", true}, {"POST", "/work-items", true},
		{"GET", "/work-items/work_1", true}, {"POST", "/work-items/work_1", false},
		{"GET", "/work-items/work_1/attempts", true}, {"POST", "/work-items/work_1/attempts", false},
		{"GET", "/work-items/work_1/files", true}, {"POST", "/work-items/work_1/files", true},
		{"GET", "/work-items/work_1/attempts/attempt_one/changes", true},
		{"POST", "/work-items/work_1/attempts/attempt_one/changes", false},
		{"GET", "/work-items/work_1/instruction", true}, {"POST", "/work-items/work_1/instruction", false},
		{"POST", "/work-items/work_1/continue", true}, {"GET", "/work-items/work_1/continue", false},
		{"POST", "/work-items/work_1/continue/extra", false},
		{"POST", "/work-items/work_1/run", true}, {"POST", "/work-items/work_1/cancel", true},
		{"POST", "/work-items/work_1/review", true}, {"GET", "/work-items/work_1/run", false},
		{"POST", "/work-items/work_1/exec", false}, {"GET", "/work-items/work_1/attempts/other", false},
	} {
		if got := shared.DashboardBodyLimit(test.method, test.path) > 0; got != test.allowed {
			t.Errorf("%s %s: allowed=%v", test.method, test.path, got)
		}
	}
}

func TestUIRouteBodyBoundaries(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, err := io.Copy(io.Discard, r.Body); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer upstream.Close()
	handler := interactiveFixture(t, upstream.URL, "private-operator")
	for _, tc := range []struct {
		method, path string
		limit        int
	}{
		{"POST", "/forge-hosts", 4096},
		{"POST", "/forge-connections/forge_one/issues/1/import", 4096},
		{"POST", "/board/work_one/sync", 4096},
		{"POST", "/board/work_one", 100000},
		{"GET", "/board", 100000},
		{"POST", "/subscriptions/sub_one/delete", 70 << 10},
		{"POST", "/workspaces/ws_one/subscription/load", 4096},
		{"POST", "/work-items", 400000},
		{"POST", "/work-items/work_one/continue", 6 << 20},
		{"POST", "/projects/project_one/hermes/matrix/start", 32768},
		{"POST", "/connection-profiles/github/delete", 32768},
		{"POST", "/workspaces/ws_one/tasks/task_one/cancel", 70 << 10},
		{"POST", "/workspaces/ws_one/terminals/term_one/close", 70 << 10},
		{"POST", "/project-exchanges/exchange_one/exports", 100000},
	} {
		t.Run(tc.method+tc.path, func(t *testing.T) {
			for _, over := range []int{0, 1} {
				r := httptest.NewRequest(tc.method, "http://127.0.0.1:8080/ui-api"+tc.path, strings.NewReader(strings.Repeat(" ", tc.limit+over)))
				r.Header.Set("X-Workbench-Request", "1")
				r.Header.Set("Content-Type", "application/json")
				w := httptest.NewRecorder()
				handler.ServeHTTP(w, r)
				if over == 0 && w.Code != http.StatusNoContent || over != 0 && w.Code == http.StatusNoContent {
					t.Fatalf("limit + %d: status = %d", over, w.Code)
				}
			}
		})
	}
}

func TestScopedQueries(t *testing.T) {
	const origin = "http://127.0.0.1:8080"
	for _, tc := range []struct {
		name, method, path, query string
		invalid                   []string
	}{
		{"forge pagination", "GET", "/forge-connections/forge_one/issues", "project_id=default&page=2", []string{"/workspaces?project_id=default&page=2", "/forge-connections/forge_one/issues?page=1&page=2"}},
		{"board presence", "GET", "/projects/default/design-room/live", "presence=1", []string{"/projects/default/design-room?presence=1", "/projects/default/design-room/live?presence=1&presence=2"}},
		{"history", "GET", "/workspaces/ws_one/history", "episode=task_one&after=20", []string{"/workspaces/ws_one/history?episode=../bad&after=20", "/workspaces/ws_one/history?episode=task_one&episode=task_two", "/workspaces/ws_one/history?episode=task_one&unexpected=1", "/workspaces/ws_one/logs?episode=task_one"}},
		{"graph", "POST", "/projects/project_one/checkouts/main/repository", "view=graph", []string{"/projects/project_one/checkouts/main/repository?view=other", "/projects/project_one/checkouts/main/repository?view=graph&view=graph"}},
		{"title", "GET", "/work-items/work_one/instruction", "project_id=project_one&revision=first", []string{"/work-items/work_one/instruction?revision=other", "/work-items/work_one/instruction?project_id=project_one&revision=first&revision=first", "/work-items/work_one/attempts?project_id=project_one&revision=first"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				want, _ := url.ParseQuery(tc.query)
				if r.Method != tc.method || r.URL.Path != "/v1"+tc.path || r.URL.Query().Encode() != want.Encode() || r.Header.Get("Authorization") != "Bearer private-operator" {
					t.Errorf("upstream request %s %s", r.Method, r.URL)
				}
				w.WriteHeader(204)
			}))
			defer upstream.Close()
			h := interactiveFixture(t, upstream.URL, "private-operator")
			call := func(path string) int {
				return serveRequest(h, browserRequest(tc.method, origin+"/ui-api"+path, origin, "{}", nil)).Code
			}
			if code := call(tc.path + "?" + tc.query); code != 204 {
				t.Errorf("valid query returned %d", code)
			}
			for _, path := range tc.invalid {
				if code := call(path); code != 400 {
					t.Errorf("%s returned %d", path, code)
				}
			}
			if calls != 1 {
				t.Errorf("upstream received %d requests", calls)
			}
		})
	}
}

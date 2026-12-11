package dashboard

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestMutationOriginAndMarker(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("untrusted request reached control plane") }))
	defer upstream.Close()
	h := interactiveFixture(t, upstream.URL, "control-token")
	const origin = "http://127.0.0.1:8080"
	for _, path := range []string{
		"/projects/one/design-room/rename-thread",
		"/projects/one/design-room/thread-state",
		"/projects/one/design-room/threads",
		"/projects/one/design-room/notes",
		"/projects/one/design-room/discussion",
		"/projects/one/design-room",
		"/projects/one/design-room/delete-diagram",
		"/projects/one/design-room/report",
		"/projects/one/design-room/draft-document",
		"/projects/one/design-room/suggest-tickets",
		"/projects/one/design-room/save-proposal",
		"/projects/one/design-room/ticket-comment",
		"/projects/one/design-room/create-ticket",
		"/projects/one/design-room/ask",
		"/projects/one/design-room/approve",
		"/projects/one/checkouts/one/repository",
		"/projects/one/checkouts/one/files",
		"/projects/one/repositories",
		"/projects/one/files",
		"/projects/one/files/delete",
		"/workspaces/one/analysis/datasets/upload?name=test.csv",
		"/workspaces/one/analysis/datasets/one/preview",
		"/workspaces/one/analysis/artifacts/one/data",
		"/workspaces/one/analysis/artifacts/one/delete",
		"/projects/one/analysis/saved-visualizations",
		"/projects/one/analysis/visualization-details",
		"/subscriptions",
		"/subscriptions/one",
		"/subscriptions/one/delete",
		"/board",
		"/board/one",
		"/board/one/sync",
		"/board/one/start",
		"/forge-hosts",
		"/forge-connections",
		"/forge-connections/one/issues",
		"/forge-connections/one/issues/1",
		"/forge-connections/one/issues/1/import",
		"/forge-connections/one/delete",
		"/work-items",
		"/work-items/one/files",
		"/work-items/one/reports",
		"/work-items/one/responsibility",
		"/work-items/one/run",
		"/work-items/one/archive",
		"/work-items/one/cancel",
		"/work-items/one/review",
		"/work-items/one/continue",
		"/work-items/one/image",
		"/work-items/one/data",
		"/connection-profiles",
		"/connection-profiles/one",
		"/connection-profiles/one/delete",
		"/projects",
		"/projects/one/members",
		"/projects/one/accept-invitation",
		"/projects/one/delete",
		"/projects/one/namespace",
		"/projects/one/rename",
		"/projects/one/coordination",
		"/projects/one/hermes",
		"/projects/one/hermes/matrix-credential",
		"/projects/one/hermes/discover",
		"/projects/one/hermes/assistant",
		"/projects/one/hermes/matrix/start",
		"/projects/one/hermes/matrix/stop",
		"/schedules",
		"/schedules/one/enable",
		"/schedules/one/disable",
		"/schedules/one/run-now",
		"/schedules/one/update",
		"/schedules/one/delete",
		"/workspaces",
		"/workspaces/one/setup",
		"/workspaces/one/subscription/load",
		"/workspaces/one/subscription/unload",
		"/workspaces/one/terminals",
		"/workspaces/one/terminals/one/exchange",
		"/workspaces/one/terminals/one/close",
		"/workspaces/one/applications",
		"/workspaces/one/retained-previews",
		"/workspaces/one/services/one/revoke",
		"/workspaces/one/services/one/release",
		"/workspaces/one/history/feedback",
		"/workspaces/one/history/purpose",
		"/workspaces/one/delete",
		"/workspaces/one/update",
		"/workspaces/one/update-preference",
		"/workspaces/one/start",
		"/workspaces/one/stop",
		"/workspaces/one/desktop-pair",
		"/workspaces/one/enable-t3",
		"/workspaces/one/settings",
		"/workspaces/one/tasks",
		"/workspaces/one/tasks/one/cancel",
		"/project-exchanges",
		"/project-exchanges/one/approve",
		"/project-exchanges/one/revoke",
		"/project-exchanges/one/exports",
		"/exchange-exports/one/submit",
		"/note-publications",
		"/file-handoffs",
		"/workspaces/one/services/one/connect",
	} {
		t.Run(path, func(t *testing.T) {
			for _, tc := range []struct{ origin, marker string }{{origin, ""}, {"https://foreign.example", "1"}} {
				r := browserRequest("POST", origin+"/ui-api"+path, tc.origin, "{}", nil)
				if strings.Contains(path, "/upload?") {
					r.Header.Set("Content-Type", "application/octet-stream")
				}
				r.Header.Set("X-Workbench-Request", tc.marker)
				if w := serveRequest(h, r); w.Code != 403 {
					t.Errorf("origin %q marker %q returned %d", tc.origin, tc.marker, w.Code)
				}
			}
		})
	}
}

func TestConsoleTicketsAndOriginBoundary(t *testing.T) {
	const id = "ws_0123456789abcdef0123456789abcdef"
	var calls int
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Header.Get("Cookie") != "" {
			t.Error("console proxy forwarded browser cookies")
		}
		if r.Header.Get("Authorization") != "Bearer private-control-token" {
			t.Error("missing internal control authority")
		}
		if strings.HasSuffix(r.URL.Path, "/start") {
			io.WriteString(w, `{"id":"`+id+`","state":"READY"}`)
		} else {
			io.WriteString(w, `{"native":true}`)
		}
	}))
	defer upstream.Close()
	handler := interactiveFixture(t, upstream.URL, "private-control-token")
	request := func(method, path, host, origin, body string, cookie *http.Cookie) *httptest.ResponseRecorder {
		r := browserRequest(method, path, origin, body, cookie)
		r.Host = host
		return serveRequest(handler, r)
	}
	host := "ws-0123456789abcdef0123456789abcdef.localhost:8080"
	for _, tt := range []struct{ method, path, host, origin string }{{"GET", "/", "evil.example", ""}, {"POST", "/ui-api/workspaces", "127.0.0.1:8080", "https://evil.example"}, {"GET", "/ui-api/arbitrary", "127.0.0.1:8080", ""}, {"GET", "/", host, ""}} {
		if response := request(tt.method, tt.path, tt.host, tt.origin, `{}`, nil); response.Code < 400 {
			t.Fatal("untrusted request accepted")
		}
	}
	if calls != 0 {
		t.Fatal("untrusted request reached control plane")
	}
	start := request("POST", "/ui-api/workspaces/"+id+"/start", "127.0.0.1:8080", "http://127.0.0.1:8080", `{"idempotency_key":"start-key"}`, nil)
	if start.Code != 200 || strings.Contains(start.Body.String(), "private-control-token") {
		t.Fatal("start response unsafe")
	}
	var data struct {
		Ticket string `json:"console_ticket"`
	}
	if json.Unmarshal(start.Body.Bytes(), &data) != nil || data.Ticket == "" {
		t.Fatal("missing one-time ticket")
	}
	body := `{"ticket":"` + data.Ticket + `"}`
	connected := request("POST", "/connect", host, "http://"+host, body, nil)
	if connected.Code != 200 {
		t.Fatal("ticket not accepted")
	}
	cookies := connected.Result().Cookies()
	if len(cookies) != 1 || !cookies[0].HttpOnly || cookies[0].Domain != "" || cookies[0].SameSite != http.SameSiteStrictMode {
		t.Fatal("browser session not host-scoped")
	}
	if duplicate := request("POST", "/connect", host, "http://"+host, body, nil); duplicate.Code != 403 {
		t.Fatal("connection ticket replay accepted")
	}
	if response := request("GET", "/api/auth/session", host, "http://"+host, "", cookies[0]); response.Code != 200 || !strings.Contains(response.Body.String(), "native") {
		t.Fatal("native route failed")
	}
	if response := request("GET", "/api/auth/session", "ws-fedcba9876543210fedcba9876543210.localhost:8080", "", "", cookies[0]); response.Code != 401 {
		t.Fatal("cross-workspace cookie accepted")
	}
	if response := request("POST", "/api/mutation", host, "https://evil.example", `{}`, cookies[0]); response.Code != 403 {
		t.Fatal("cross-origin mutation accepted")
	}
}

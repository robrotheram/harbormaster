package api

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"agent-workbench/internal/dashboard"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func TestDesktopOAuthProxyMembership(t *testing.T) {
	t.Parallel()
	s, runtime := setup(t)
	s.cfg.HumanSigningKey = strings.Repeat("k", 32)
	project := domainProject(t, s, "desktop")
	other := domainProject(t, s, "private")
	const origin = "https://dashboard.example.test"
	const issuer = "https://login.example.test"
	member := store.ProjectMember{ProjectID: project.ID, UserID: shared.SubscriptionIdentity("oauth:"+issuer, "alice"), Email: "alice@example.com", Role: "member", Status: "active"}
	if err := s.Store.SaveMember(t.Context(), member, 0, "", true); err != nil {
		t.Fatal(err)
	}
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" || strings.Contains(r.Header.Get("X-Forwarded-Uri"), "?") {
			t.Error("credentials or query sent to proxy")
		}
		switch r.Header.Get("Cookie") {
		case "session=alice":
			w.Header().Set("X-Auth-Request-User", "alice")
			w.Header().Set("X-Auth-Request-Email", member.Email)
		case "session=other":
			w.Header().Set("X-Auth-Request-Email", "denied@example.com")
		default:
			w.WriteHeader(401)
		}
	}))
	defer proxy.Close()
	control := httptest.NewServer(s.Handler())
	defer control.Close()
	next, err := dashboard.NewHostedInteractiveHandler(control.URL, control.URL, strings.Repeat("r", 32), s.cfg.HumanSigningKey)
	if err != nil {
		t.Fatal(err)
	}
	h, err := dashboard.NewOAuthProxyHandler(next, dashboard.OAuthProxyConfig{Origin: origin, AuthURL: proxy.URL + "/oauth2/auth", PublicURL: issuer, AllowedEmails: []string{member.Email}})
	if err != nil {
		t.Fatal(err)
	}
	call := func(path, body, cookie, token string, want int) *httptest.ResponseRecorder {
		t.Helper()
		method := "GET"
		if body != "" {
			method = "POST"
		}
		r := httptest.NewRequest(method, origin+path, strings.NewReader(body))
		r.Header.Set("Origin", origin)
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Workbench-Request", "1")
		if cookie != "" {
			r.Header.Set("Cookie", "session="+cookie)
		}
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s: got %d, want %d", path, w.Code, want)
		}
		return w
	}
	call("/auth/desktop", "", "", "", 200)
	var codes struct {
		Device string `json:"device_code"`
		Code   string `json:"user_code"`
	}
	decodeResponse(t, call("/auth/desktop/start", "{}", "", "", 200), &codes)
	body := fmt.Sprintf(`{"user_id":"alice","user_code":%q,"decision":"connect"}`, codes.Code)
	call("/auth/desktop", body, "", "", 401)
	call("/auth/desktop", body, "other", "", 403)
	call("/auth/desktop", body, "alice", "", 204)
	var session struct {
		Token string `json:"access_token"`
	}
	decodeResponse(t, call("/auth/desktop/token", fmt.Sprintf(`{"device_code":%q}`, codes.Device), "", "", 200), &session)
	list := call("/ui-api/projects", "", "", session.Token, 200).Body.String()
	if !strings.Contains(list, project.ID) || strings.Contains(list, other.ID) {
		t.Fatal("project visibility differs from membership")
	}
	board := "/ui-api/board?project_id="
	call(board+project.ID, "", "", session.Token, 200)
	call(board+other.ID, "", "", session.Token, 404)
	call("/ui-api/projects/"+other.ID+"/design-room", "", "", session.Token, 404)
	threads := "/ui-api/work-items?project_id="
	call(threads+project.ID, "", "", session.Token, 200)
	call(threads+other.ID, "", "", session.Token, 404)
	draft := func(id string) string {
		return fmt.Sprintf(`{"project_id":%q,"empty_thread":true,"kind":"software","idempotency_key":"desktop-thread"}`, id)
	}
	call("/ui-api/work-items", draft(other.ID), "", session.Token, 404)
	call("/ui-api/work-items", draft(project.ID), "", session.Token, 201)
	checkStatus(t, request(t, s, "POST", "/v1/projects/"+project.ID+"/members", `{"email":"alice@example.com","role":"member","revision":1,"action":"revoke"}`), 200)
	call(board+project.ID, "", "", session.Token, 404)
	call(threads+project.ID, "", "", session.Token, 404)
	call("/ui-api/work-items", draft(project.ID), "", session.Token, 404)
	call("/auth/logout", "{}", "alice", "", 200)
	call("/ui-api/projects", "", "", session.Token, 401)
	if runtime.starts != 0 {
		t.Fatal("desktop access started a worker")
	}
}

package api

import (
	"agent-workbench/internal/store"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"agent-workbench/internal/shared"
)

func TestManagementRouteCredentialFences(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	own := domainProject(t, s, "own")
	foreign := domainProject(t, s, "foreign")
	worker := domainWorkspace(t, s, "control-token", foreign.ID, "foreign")
	s.cfg.ProjectTokens = map[string]string{"own-project": own.ID}
	member := store.ProjectMember{ProjectID: own.ID, UserID: "user_member", Email: "member@example.com", Role: "member", Status: "active"}
	if err := s.Store.SaveMember(t.Context(), member, 0, "", true); err != nil {
		t.Fatal(err)
	}
	human, err := shared.IssueHumanAccess(s.cfg.HumanSigningKey, shared.HumanIdentity{ID: member.UserID, Email: member.Email}, s.now().Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	handler := s.Handler()
	params := regexp.MustCompile(`\{[^}]+\}`)
	for _, pattern := range shared.ManagementPatterns() {
		method, path, ok := strings.Cut(pattern, " ")
		if !ok {
			method, path = http.MethodGet, pattern
		}
		scoped := strings.HasPrefix(path, "/v1/projects/{id}") || strings.HasPrefix(path, "/v1/workspaces/{id}")
		path = strings.NewReplacer("/projects/{id}", "/projects/"+foreign.ID, "/workspaces/{id}", "/workspaces/"+worker.ID, "{action}", "exchange", "{path...}", "status").Replace(path)
		path = params.ReplaceAllString(path, "test_id")
		if !scoped {
			path += "?project_id=" + foreign.ID
		}
		body := "{}"
		switch pattern {
		case "POST /v1/workspaces/{id}/update", "POST /v1/workspaces/{id}/start", "POST /v1/workspaces/{id}/stop", "POST /v1/workspaces/{id}/enable-t3", "POST /v1/workspaces/{id}/tasks/{task}/cancel":
			body = `{"idempotency_key":"deny"}`
		case "POST /v1/workspaces/{id}/update-preference":
			body = `{"enabled":true}`
		case "POST /v1/workspaces/{id}/settings":
			body = `{"idle_timeout_minutes":60,"connections":{"mode":"blocked","destinations":[]}}`
		case "POST /v1/workspaces/{id}/retained-previews":
			body = `{"retained_workspace_id":"ws_other","artifact_id":"artifact_one","ttl_seconds":60}`
		case "POST /v1/workspaces/{id}/services/{service}/fetch":
			body = `{"path":"index.html"}`
		case "POST /v1/connection-profiles", "POST /v1/connection-profiles/{id}":
			body = `{"name":"Escalation","policy":{"mode":"open","destinations":[]},"revision":1}`
		case "POST /v1/workspaces/{id}/tasks":
			body = `{"instruction":"denied","idempotency_key":"deny"}`
		}
		t.Run(pattern, func(t *testing.T) {
			call := func(token string) int {
				r := httptest.NewRequest(method, path, strings.NewReader(body))
				if token != "" {
					r.Header.Set("Authorization", "Bearer "+token)
				}
				w := httptest.NewRecorder()
				handler.ServeHTTP(w, r)
				return w.Code
			}
			if got := call(""); got != 401 {
				t.Fatalf("unauthenticated status = %d, want 401", got)
			}
			for _, credential := range []string{"own-project", human} {
				switch {
				case strings.Contains(pattern, "/workspaces/{id}/artifacts"),
					strings.Contains(pattern, "/workspaces/{id}/retained-previews"),
					strings.Contains(pattern, "/workspaces/{id}/services/"):
					if got := call(credential); got != 404 {
						t.Fatalf("foreign preview revealed existence: %d", got)
					}
				case pattern == "POST /v1/projects/{id}/accept-invitation" && credential == human:
					if got := call(credential); got != 409 {
						t.Fatalf("uninvited human accepted a foreign membership: %d", got)
					}
				case scoped:
					if got := call(credential); got != 403 && got != 404 {
						t.Fatalf("foreign project status = %d, want 403 or 404", got)
					}
				case strings.HasPrefix(pattern, "POST /v1/connection-profiles"), strings.Contains(pattern, "/v1/forge-"):
					if got := call(credential); got != 403 {
						t.Fatalf("project credential on platform route = %d, want 403", got)
					}
				}

			}

		})
	}
	if rt.starts != 0 {
		t.Fatal("denied request allocated compute")
	}
}

package api

import (
	"strings"
	"testing"

	"agent-workbench/internal/store"
)

func TestWorkerAdminAccessAndNoImplicitStart(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	ws := create(t, s, "terminal")
	s.cfg.ProjectTokens = map[string]string{"project-agent": ws.ProjectID}
	worker := "/v1/workspaces/" + ws.ID
	const body = `{"id":"terminal_test","cols":80,"rows":24}`
	for _, test := range []struct{ endpoint, body string }{
		{"setup", `{"operation":"tools-restore"}`},
		{"terminals", body},
	} {
		t.Run(test.endpoint, func(t *testing.T) {
			path := worker + "/" + test.endpoint
			denied := domainRequest(t, s, "project-agent", "POST", path, test.body)
			checkStatus(t, denied, 403)
			if !strings.Contains(denied.Body.String(), "PROJECT_ADMIN_REQUIRED") {
				t.Fatal(denied.Body)
			}
			stopped := request(t, s, "POST", path, test.body)
			checkStatus(t, stopped, 409)
			if !strings.Contains(stopped.Body.String(), "WORKSPACE_NOT_READY") {
				t.Fatal(stopped.Body)
			}
			if observation, err := rt.Inspect(t.Context(), ws.ID); err != nil || observation.Ready || rt.starts != 0 {
				t.Fatal("request started a worker", observation, err)
			}
		})
	}
	path := worker + "/terminals"
	checkStatus(t, request(t, s, "POST", "/v1/workspaces/"+ws.ID+"/start", `{"idempotency_key":"terminal-start"}`), 200)
	checkStatus(t, request(t, s, "POST", path, body), 201)
	if r := domainRequest(t, s, "project-agent", "POST", path+"/terminal_test/exchange", `{"cols":80,"rows":24}`); r.Code != 403 {
		t.Fatal("project agent read operator shell")
	}
	if r := request(t, s, "POST", path+"/terminal_test/exchange", `{"cols":80,"rows":24}`); r.Code != 200 || r.Header().Get("Cache-Control") != "no-store" {
		t.Fatal(r.Code, r.Body.String())
	}
	checkStatus(t, request(t, s, "POST", path+"/terminal_test/close", `{}`), 200)
}

func TestProjectAdminCanManageWorkerTerminal(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	ws := create(t, s, "project-terminal")
	for _, member := range []store.ProjectMember{
		{Email: "admin@example.com", UserID: "user_admin_example_com", Role: "admin"},
		{Email: "member@example.com", UserID: "user_member_example_com", Role: "member"},
	} {
		member.ProjectID = ws.ProjectID
		member.Status = "active"
		if err := s.Store.SaveMember(t.Context(), member, 0, "", true); err != nil {
			t.Fatal(err)
		}
	}

	worker := "/v1/workspaces/" + ws.ID
	checkStatus(t, request(t, s, "POST", worker+"/start", `{"idempotency_key":"project-terminal-start"}`), 200)
	if r := humanRequest(t, s, "member@example.com", "GET", worker+"/console/api/auth/session", ""); r.Code != 403 {
		t.Fatal("project member reached the interactive console", r.Code, r.Body.String())
	}

	for _, action := range []struct {
		path string
		body string
		want int
	}{
		{"/terminals", `{"id":"terminal_test","cols":80,"rows":24}`, 201},
		{"/terminals/terminal_test/exchange", `{"cols":80,"rows":24}`, 200},
		{"/terminals/terminal_test/close", `{}`, 200},
	} {
		t.Run(action.path, func(t *testing.T) {
			path := worker + action.path
			if r := humanRequest(t, s, "member@example.com", "POST", path, action.body); r.Code != 403 {
				t.Fatal("project member", r.Code, r.Body.String())
			}
			if r := humanRequest(t, s, "outsider@example.com", "POST", path, action.body); r.Code != 404 {
				t.Fatal("nonmember", r.Code, r.Body.String())
			}
			if r := humanRequest(t, s, "admin@example.com", "POST", path, action.body); r.Code != action.want {
				t.Fatal("project admin", r.Code, r.Body.String())
			}
		})
	}
}

package api

import (
	"fmt"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func TestChatPrivacyWorkerAccess(t *testing.T) {
	t.Parallel()
	s, runtime := setup(t)
	project := domainProject(t, s, "private-workers")
	s.cfg.ProjectFiles = testProjectBlobs{}
	s.cfg.ProjectTokens = map[string]string{"automation": project.ID}
	s.cfg.PlatformAdminEmails = map[string]bool{"bob@example.com": true}
	for _, name := range []string{"alice", "bob"} {
		member := store.ProjectMember{ProjectID: project.ID, Email: name + "@example.com", UserID: "user_" + name + "_example_com", Role: "admin", Status: "active"}
		if err := s.Store.SaveMember(t.Context(), member, 0, "", true); err != nil {
			t.Fatal(err)
		}
	}
	legacy := domainWorkspace(t, s, "control-token", project.ID, "legacy")
	automation := domainWorkspace(t, s, "automation", project.ID, "automation")
	created := humanRequest(t, s, "alice@example.com", "POST", "/v1/workspaces", fmt.Sprintf(`{"project_id":%q,"idempotency_key":"alice"}`, project.ID))
	checkStatus(t, created, 201)
	var alice shared.Workspace
	decodeResponse(t, created, &alice)
	if strings.Contains(created.Body.String(), "user_alice_example_com") {
		t.Fatal("worker owner exposed")
	}
	for id, want := range map[string]string{legacy.ID: "", automation.ID: shared.ProjectCredentialOwner, alice.ID: "user_alice_example_com"} {
		ws, err := s.Store.Workspace(t.Context(), id)
		if err != nil || ws.AgentOwner != want {
			t.Fatalf("owner of %s = %q, %v", id, ws.AgentOwner, err)
		}
	}

	// A worker may contain private prompts even when nobody has started it yet.
	for _, ws := range []shared.Workspace{legacy, alice, automation} {
		root := "/v1/workspaces/" + ws.ID
		for _, route := range []struct{ method, path, body string }{
			{"GET", "/history", ""},
			{"GET", "/history/export", ""},
			{"GET", "/tasks/task_1", ""},
			{"GET", "/tasks/task_1/result?no_start=1", ""},
			{"POST", "/tasks/task_1/cancel", `{"idempotency_key":"cancel"}`},
			{"POST", "/tasks", `{"instruction":"read worker data","idempotency_key":"inspect"}`},
			{"POST", "/applications", `{}`},
			{"POST", "/terminals", `{}`},
			{"GET", "/setup", ""},
			{"GET", "/console/api/auth/session", ""},
		} {
			t.Run(ws.ID+route.path, func(t *testing.T) {
				checkStatus(t, humanRequest(t, s, "bob@example.com", route.method, root+route.path, route.body), 404)
				if ws.ID != legacy.ID {
					checkStatus(t, request(t, s, route.method, root+route.path, route.body), 404)
				}
				if ws.ID != automation.ID {
					denied := domainRequest(t, s, "automation", route.method, root+route.path, route.body)
					if denied.Code != 404 && denied.Code != 403 {
						t.Fatal("project credential reached another owner's worker", denied.Code)
					}
				}
			})
		}
	}
	checkStatus(t, humanRequest(t, s, "alice@example.com", "GET", "/v1/workspaces/"+alice.ID+"/history", ""), 409)
	checkStatus(t, domainRequest(t, s, "automation", "GET", "/v1/workspaces/"+automation.ID+"/history", ""), 409)
	checkStatus(t, request(t, s, "GET", "/v1/workspaces/"+legacy.ID+"/history", ""), 409)

	for _, tc := range []struct {
		workspace, source string
		want              int
	}{
		{legacy.ID, "notes.md", 404},
		{alice.ID, "work-requests/request.md", 400},
	} {
		body := fmt.Sprintf(`{"worker_id":%q,"source_path":%q,"path":"shared.md","idempotency_key":"share-file"}`, tc.workspace, tc.source)
		checkStatus(t, humanRequest(t, s, "alice@example.com", "POST", "/v1/projects/"+project.ID+"/files", body), tc.want)
		body = fmt.Sprintf(`{"source_id":%q,"source_path":%q,"destination_id":%q,"destination_path":"copy.md"}`, tc.workspace, tc.source, automation.ID)
		checkStatus(t, humanRequest(t, s, "alice@example.com", "POST", "/v1/file-handoffs", body), tc.want)
	}
	checkStatus(t, domainRequest(t, s, "automation", "POST", "/v1/schedules", scheduleRequestBody(project.ID, legacy.ID, "job", s.now())), 404)
	retry := fmt.Sprintf(`{"project_id":%q,"idempotency_key":"legacy","name":"private project workspace","agent_kind":"t3"}`, project.ID)
	checkStatus(t, domainRequest(t, s, "automation", "POST", "/v1/workspaces", retry), 404)
	if runtime.starts != 0 {
		t.Fatal("private reads or rejected actions started a worker")
	}
}

func TestChatPrivacyAutomationAgent(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	project := domainProject(t, s, "automation-agents")
	s.cfg.ProjectTokens = map[string]string{"automation": project.ID}
	req := fmt.Sprintf(`{"project_id":%q,"project_agent":true}`, project.ID)
	createAgent := func(token string, status int) shared.Workspace {
		t.Helper()
		w := domainRequest(t, s, token, "POST", "/v1/workspaces", req)
		checkStatus(t, w, status)
		var out shared.Workspace
		decodeResponse(t, w, &out)
		ws, err := s.Store.Workspace(t.Context(), out.ID)
		if err != nil {
			t.Fatal(err)
		}
		return ws
	}
	operator := createAgent("control-token", 201)
	agent := createAgent("automation", 201)
	if agent.ID == operator.ID || agent.AgentOwner != shared.ProjectCredentialOwner || agent.PersonalAgent() {
		t.Fatal("automation reused another owner's home or acquired personal subscription semantics")
	}
	if retry := createAgent("automation", 200); retry.ID != agent.ID {
		t.Fatal("automation did not reuse its own worker")
	}
}

func TestChatPrivacyWorkRequiresOwnedTarget(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	project := domainProject(t, s, "work-privacy")
	s.cfg.ProjectTokens = map[string]string{"automation": project.ID}
	legacy := domainWorkspace(t, s, "control-token", project.ID, "operator")
	dedicated := domainWorkspace(t, s, "automation", project.ID, "automation")
	post := func(path, body string, status int) {
		t.Helper()
		checkStatus(t, domainRequest(t, s, "automation", "POST", path, body), status)
	}
	digest := strings.Repeat("a", 64)
	for _, spec := range []string{
		`"instruction":"Private prompt"`,
		`"empty_thread":true`,
		fmt.Sprintf(`"specification_path":"brief.md","specification_digest":%q`, digest),
	} {
		body := fmt.Sprintf(`{"kind":"software","project_id":%q,"workspace_id":%q,"idempotency_key":"denied",%s}`, project.ID, legacy.ID, spec)
		post("/v1/work-items", body, 404)
	}
	for _, spec := range []string{
		fmt.Sprintf(`"specification_path":"work-requests/chat.md","specification_digest":%q`, digest),
		`"instruction":"Private prompt","artifact_paths":["work-requests/chat.md"]`,
	} {
		body := fmt.Sprintf(`{"kind":"software","project_id":%q,"workspace_id":%q,"idempotency_key":"invalid",%s}`, project.ID, dedicated.ID, spec)
		post("/v1/work-items", body, 400)
	}
	// A legacy record may still point to an operator worker. Recheck that
	// target when dispatching, even with no provider or subscription gateway.
	item, _, err := s.workRepository().CreateWork(t.Context(), shared.WorkItem{
		Kind: "software", ProjectID: project.ID, WorkspaceID: legacy.ID, ChatOwnerID: "project-credential",
		SpecificationPath: "brief.md", SpecificationDigest: digest,
	}, "stale-target")
	if err != nil {
		t.Fatal(err)
	}
	post("/v1/work-items/"+item.ID+"/run", fmt.Sprintf(`{"project_id":%q,"idempotency_key":"run"}`, project.ID), 404)
	post("/v1/board/"+item.ID+"/start", fmt.Sprintf(`{"project_id":%q,"revision":0}`, project.ID), 404)
	attempts, err := s.workRepository().Attempts(t.Context(), project.ID, item.ID)
	if err != nil || len(attempts) != 0 || rt.starts != 0 {
		t.Fatalf("forbidden execution started worker or created an attempt: %v, %v", attempts, err)
	}

	// The same request on a credential-owned worker can still be queued.
	valid := fmt.Sprintf(`{"kind":"software","project_id":%q,"workspace_id":%q,"idempotency_key":"owned","specification_path":"brief.md","specification_digest":%q}`, project.ID, dedicated.ID, digest)
	created := domainRequest(t, s, "automation", "POST", "/v1/work-items", valid)
	checkStatus(t, created, 201)
	var own shared.WorkItem
	decodeResponse(t, created, &own)
	run := "/v1/work-items/" + own.ID + "/run"
	body := fmt.Sprintf(`{"project_id":%q,"idempotency_key":"run"}`, project.ID)
	post(run, body, 202)
	replay := request(t, s, "POST", run, body)
	checkStatus(t, replay, 202)
	if strings.Contains(replay.Body.String(), "brief.md") || strings.Contains(replay.Body.String(), digest) || strings.Contains(replay.Body.String(), "chat_owner_id") {
		t.Fatal("replaying a delivery receipt exposed private fields")
	}
}

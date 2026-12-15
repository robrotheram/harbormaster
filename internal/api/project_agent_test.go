package api

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"agent-workbench/internal/shared"
)

func TestProjectAgentConcurrentThreadsAndReplacement(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	p := domainProject(t, s, "agent-project")
	other := domainProject(t, s, "other-project")
	manual := domainWorkspace(t, s, "control-token", p.ID, "manual")
	endpoint := "/v1/workspaces"
	ensure := func(project string, status int) shared.Workspace {
		response := request(t, s, "POST", endpoint, fmt.Sprintf(`{"project_id":%q,"project_agent":true}`, project))
		checkStatus(t, response, status)
		var ws shared.Workspace
		decodeResponse(t, response, &ws)
		if !ws.ProjectAgent || ws.ProjectID != project || ws.ID == manual.ID || ws.State != "STOPPED" || ws.Ready {
			t.Fatalf("expected a separate, sleeping project agent: %+v", ws)
		}
		return ws
	}
	checkStatus(t, request(t, s, "POST", endpoint, fmt.Sprintf(`{"project_id":%q,"idempotency_key":":project-agent"}`, p.ID)), 400)
	checkStatus(t, request(t, s, "POST", endpoint, fmt.Sprintf(`{"project_id":%q,"project_agent":true,"name":"custom"}`, p.ID)), 400)
	var items [4]shared.WorkItem
	var replies [4]*httptest.ResponseRecorder
	var wg sync.WaitGroup
	for i := range items {
		wg.Go(func() {
			replies[i] = request(t, s, "POST", "/v1/work-items", fmt.Sprintf(`{"project_id":%q,"empty_thread":true,"kind":"software","idempotency_key":"thread-%d"}`, p.ID, i))
		})
	}
	wg.Wait()
	for i, response := range replies {
		checkStatus(t, response, http.StatusCreated)
		decodeResponse(t, response, &items[i])
	}
	agent := ensure(p.ID, 200)
	for _, item := range items {
		if item.WorkspaceID != agent.ID || item.LatestAttemptID != "" {
			t.Fatal("new thread was not bound to the idle project agent", item)
		}
	}
	if ensure(other.ID, 201).ID == agent.ID {
		t.Fatal("agent shared across projects")
	}
	checkStatus(t, request(t, s, "POST", endpoint+"/"+agent.ID+"/delete", fmt.Sprintf(`{"confirm_id":%q}`, agent.ID)), 200)
	replacement := ensure(p.ID, 201)
	if replacement.ID == agent.ID || replacement.HomeID == agent.HomeID {
		t.Fatal("reused a deleted worker")
	}
	retry := request(t, s, "POST", "/v1/work-items", fmt.Sprintf(`{"project_id":%q,"empty_thread":true,"kind":"software","idempotency_key":"thread-0"}`, p.ID))
	checkStatus(t, retry, 200)
	var original shared.WorkItem
	decodeResponse(t, retry, &original)
	if original.WorkspaceID != agent.ID || original.ID != items[0].ID {
		t.Fatal("thread silently moved to replacement")
	}
}

func TestProjectAgentWakesForDesignAndBoard(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	p, cards := sampleForOverview(t, s)
	path := "/v1/projects/" + p.ID + "/design-room/ask"
	s.cfg.RequireAgentSelection = true
	checkStatus(t, request(t, s, "POST", path, `{"revision":0,"question":"How does it work?"}`), 409)
	if all, err := s.Store.Workspaces(t.Context()); err != nil || len(all) != 0 {
		t.Fatal("missing selection allocated a worker", all, err)
	}
	s.cfg.RequireAgentSelection = false
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, `{"proposal":"Use a queue.","follow_up":"Which queue?","brief":"Queue the work."}`)
	}))
	defer upstream.Close()
	rt.upstream = upstream.URL
	response := request(t, s, "POST", path, `{"revision":0,"question":"How does it work?"}`)
	checkStatus(t, response, 200)
	all, err := s.Store.Workspaces(t.Context())
	if err != nil || len(all) != 1 || !all[0].ProjectAgent || !all[0].Ready {
		t.Fatal("design did not wake the project agent", all, err)
	}
	agent := all[0]
	checkStatus(t, request(t, s, "POST", "/v1/workspaces/"+agent.ID+"/stop", `{"idempotency_key":"sleep"}`), 200)
	card := cards[0]
	result := request(t, s, "POST", "/v1/board/"+card.ID+"/start", fmt.Sprintf(`{"project_id":%q,"revision":%d}`, p.ID, card.Revision))
	checkStatus(t, result, 202)
	var attempt shared.WorkAttempt
	decodeResponse(t, result, &attempt)
	if attempt.WorkspaceID != agent.ID {
		t.Fatal("board did not reuse project agent", attempt)
	}
	next := cards[1]
	blocked := request(t, s, "POST", "/v1/board/"+next.ID+"/start", fmt.Sprintf(`{"project_id":%q,"revision":%d}`, p.ID, next.Revision))
	checkStatus(t, blocked, 409)
	item, err := s.workRepository().Work(t.Context(), p.ID, next.ID)
	if !strings.Contains(blocked.Body.String(), "WORKSPACE_BUSY") || err != nil || item.WorkspaceID != "" || item.LatestAttemptID != "" {
		t.Fatal("busy agent should leave the task unassigned", blocked.Body, item, err)
	}
}

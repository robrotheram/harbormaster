package api

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"agent-workbench/internal/subscriptions"
)

func TestPersonalAgentIsolation(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	rt.projectDir = t.TempDir()
	s.cfg.ProjectFiles = testProjectBlobs{}
	s.cfg.DefaultWorkProvider = "codex"
	// Hold both worker executions inside inference until all isolation checks finish.
	entered := make(chan struct{}, 2)
	release := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case entered <- struct{}{}:
		case <-r.Context().Done():
			return
		}
		select {
		case <-release:
			fmt.Fprint(w, `{"choices":[{"message":{"role":"assistant","content":"done"}}]}`)
		case <-r.Context().Done():
		}
	}))
	defer upstream.Close()
	defer close(release)
	rt.upstream = upstream.URL
	s.cfg.SubscriptionGatewayToken = "test-gateway"
	s.cfg.VerifySubscriptionGrant = func(_ context.Context, grant, id, project string) bool {
		return grant == "live-"+id && project == "default"
	}
	agents := map[string]shared.Workspace{}
	runs := map[string]shared.WorkAttempt{}
	for _, user := range []string{"alice", "bob"} {
		email := user + "@example.com"
		owner := "user_" + user + "_example_com"
		checkStatus(t, request(t, s, "POST", "/v1/projects/default/members", fmt.Sprintf(`{"email":%q,"role":"member","revision":0,"action":"invite"}`, email)), 200)
		checkStatus(t, humanRequest(t, s, email, "POST", "/v1/projects/default/accept-invitation", `{"revision":1}`), 200)
		saved := store.AgentSubscription{ID: "sub_" + user, Provider: "codex", Name: "Personal"}
		sealed, err := s.sealSubscription(owner, saved.ID, subscriptions.Credential{AccessToken: "test-" + user, ExpiresAt: time.Now().Add(time.Hour).Unix()})
		if err != nil {
			t.Fatal(err)
		}
		saved.Credential = sealed
		if err := s.Store.SaveAgentSubscription(t.Context(), owner, saved, true); err != nil {
			t.Fatal(err)
		}
		if err := s.Store.SetAgentSubscriptionDefault(t.Context(), owner, saved, true); err != nil {
			t.Fatal(err)
		}
		// Bob's first allocation happens while Alice's worker is executing.
		create := humanRequest(t, s, email, "POST", "/v1/work-items", fmt.Sprintf(`{"project_id":"default","kind":"software","instruction":"Run my task","idempotency_key":"task-%s"}`, user))
		checkStatus(t, create, 201)
		var item shared.WorkItem
		decodeResponse(t, create, &item)
		run := humanRequest(t, s, email, "POST", "/v1/work-items/"+item.ID+"/run", `{"project_id":"default","idempotency_key":"run"}`)
		checkStatus(t, run, 202)
		var a shared.WorkAttempt
		decodeResponse(t, run, &a)
		s.tickOrchestration(t.Context())
		select {
		case <-entered:
		case <-time.After(5 * time.Second):
			t.Fatal("worker never reached inference", user)
		}
		active, err := s.workRepository().Attempt(t.Context(), "default", item.ID, a.ID)
		if err != nil || active.TaskID == "" || active.WorkspaceID != item.WorkspaceID {
			t.Fatal("missing active receipt", user, err)
		}
		runs[user] = active
		response := humanRequest(t, s, email, "POST", "/v1/workspaces", `{"project_id":"default","project_agent":true}`)
		checkStatus(t, response, 200)
		var agent shared.Workspace
		decodeResponse(t, response, &agent)
		if agent.ID != active.WorkspaceID {
			t.Fatal("agent not reused")
		}
		live := humanRequest(t, s, email, "GET", "/v1/workspaces/"+agent.ID, "")
		checkStatus(t, live, 200)
		decodeResponse(t, live, &agent)
		if agent.ActiveRuns != 1 || agent.State != "BUSY" {
			t.Fatalf("%s: state %s, active runs %d", user, agent.State, agent.ActiveRuns)
		}
		agents[user] = agent
		if strings.Contains(response.Body.String(), owner) {
			t.Fatal("private owner exposed")
		}
	}
	if agents["alice"].ID == agents["bob"].ID || agents["alice"].HomeID == agents["bob"].HomeID {
		t.Fatal("shared worker or home")
	}
	for name, agent := range agents {
		other := "alice"
		if name == "alice" {
			other = "bob"
		}
		checkStatus(t, humanRequest(t, s, other+"@example.com", "GET", "/v1/workspaces/"+agent.ID, ""), 404)
		root := "/v1/workspaces/" + agent.ID
		for path, body := range map[string]string{
			root + "/tasks": `{"instruction":"try another worker","idempotency_key":"foreign-task"}`,
			root + "/stop":  `{"idempotency_key":"foreign-stop"}`,
			root + "/tasks/" + runs[name].TaskID + "/cancel": `{"idempotency_key":"foreign-cancel"}`,
			root + "/subscription/load":                      fmt.Sprintf(`{"subscription_id":"sub_%s"}`, other),
			"/v1/work-items":                                 fmt.Sprintf(`{"project_id":"default","workspace_id":%q,"kind":"software","empty_thread":true,"idempotency_key":"foreign-thread"}`, agent.ID),
		} {
			checkStatus(t, humanRequest(t, s, other+"@example.com", "POST", path, body), 404)
		}
		checkStatus(t, humanRequest(t, s, other+"@example.com", "POST", "/v1/work-items/"+runs[name].WorkItemID+"/cancel", `{"project_id":"default"}`), 403)
		listed := humanRequest(t, s, other+"@example.com", "GET", "/v1/workspaces?project_id=default", "")
		checkStatus(t, listed, 200)
		if strings.Contains(listed.Body.String(), agent.ID) {
			t.Fatal("foreign agent visible")
		}
		r := httptest.NewRequest("POST", "/internal/subscriptions/resolve", strings.NewReader(fmt.Sprintf(`{"workspace_id":%q,"grant":"live-%s","provider":"codex"}`, agent.ID, agent.ID)))
		r.Header.Set("Authorization", "Bearer test-gateway")
		w := httptest.NewRecorder()
		s.SubscriptionResolverHandler().ServeHTTP(w, r)
		checkStatus(t, w, 200)
		if !strings.Contains(w.Body.String(), "test-"+name) || strings.Contains(w.Body.String(), "test-"+other) {
			t.Fatal("wrong provider account")
		}
		wrongGrant := httptest.NewRequest("POST", "/internal/subscriptions/resolve", strings.NewReader(fmt.Sprintf(`{"workspace_id":%q,"grant":"live-%s","provider":"codex"}`, agent.ID, agents[other].ID)))
		wrongGrant.Header.Set("Authorization", "Bearer test-gateway")
		denied := httptest.NewRecorder()
		s.SubscriptionResolverHandler().ServeHTTP(denied, wrongGrant)
		checkStatus(t, denied, 401)
		if _, _, err := s.Store.WorkerAgentSubscription(t.Context(), agent.ID, "codex"); err != store.ErrNotFound {
			t.Fatal("automatic agent retained binding", err)
		}
	}
	for user, a := range runs {
		observed, err := rt.Inspect(t.Context(), a.WorkspaceID)
		if err != nil || observed.Activity.ActiveRuns != 1 {
			t.Fatal("task no longer active", user, err)
		}
	}
}

func TestPersonalWorkSurvivesReplacement(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	rt.projectDir = t.TempDir()
	s.cfg.ProjectFiles = testProjectBlobs{}
	project, cards := sampleForOverview(t, s)
	call := func(method, path, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		res := humanRequest(t, s, "alice@example.com", method, "/v1/"+path, body)
		checkStatus(t, res, status)
		return res
	}
	var first shared.WorkAttempt
	for i, card := range cards[:2] {
		var a shared.WorkAttempt
		decodeResponse(t, call("POST", "board/"+card.ID+"/start", fmt.Sprintf(`{"project_id":%q,"revision":%d}`, project.ID, card.Revision), 202), &a)
		item := waitWorkReview(t, s, project.ID, card.ID)
		if item.FileSpace != "worktree" {
			t.Fatal("private output", item.FileSpace)
		}
		if i == 0 {
			first = a
		} else if a.WorkspaceID != first.WorkspaceID || rt.starts != 1 {
			t.Fatal("worker not kept warm")
		}
	}
	if err := os.WriteFile(filepath.Join(rt.projectDir, "worktrees", first.WorkItemID, "progress.txt"), []byte("previous task output"), 0600); err != nil {
		t.Fatal(err)
	}
	ws := "workspaces/" + first.WorkspaceID
	call("POST", ws+"/stop", `{"idempotency_key":"stop"}`, 200)
	checkStatus(t, request(t, s, "POST", "/v1/"+ws+"/delete", fmt.Sprintf(`{"confirm_id":%q}`, first.WorkspaceID)), 200)
	root := "work-items/" + first.WorkItemID
	query := "?project_id=" + project.ID
	call("GET", root+"/instruction"+query, "", 200)
	call("GET", root+"/attempts/"+first.ID+"/changes"+query, "", 200)
	res := call("GET", root+"/attempts/"+first.ID+"/result"+query, "", 200)
	if !strings.Contains(res.Body.String(), "sensitive-result-marker") || rt.starts != 1 {
		t.Fatal("missing archived reply or started worker")
	}
	var next shared.WorkAttempt
	decodeResponse(t, call("POST", root+"/continue", fmt.Sprintf(`{"project_id":%q,"expected_attempt_id":%q,"instruction":"Continue the task","idempotency_key":"next"}`, project.ID, first.ID), 202), &next)
	if next.WorkspaceID == first.WorkspaceID {
		t.Fatal("failed to replace worker")
	}
	waitWorkReview(t, s, project.ID, first.WorkItemID)
	var file shared.FileHandoff
	decodeResponse(t, call("POST", root+"/files"+query, `{"path":"progress.txt"}`, 200), &file)
	if string(file.Content) != "previous task output" {
		t.Fatal("lost checkout on replacement")
	}
}

type interruptedArchive struct {
	testProjectBlobs
	interrupted bool
}

func (b *interruptedArchive) Put(ctx context.Context, key string, data []byte) error {
	if !b.interrupted && strings.HasSuffix(key, "/result") {
		b.interrupted = true
		return storageUnavailable
	}
	return b.testProjectBlobs.Put(ctx, key, data)
}

func TestPersonalArchiveRetryKeepsReceipt(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	rt.projectDir = t.TempDir()
	blobs := &interruptedArchive{testProjectBlobs: testProjectBlobs{}}
	s.cfg.ProjectFiles = blobs
	project, _ := sampleForOverview(t, s)
	post := func(path, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		res := humanRequest(t, s, "alice@example.com", "POST", path, body)
		checkStatus(t, res, status)
		return res
	}
	var item shared.WorkItem
	decodeResponse(t, post("/v1/work-items", fmt.Sprintf(`{"project_id":%q,"kind":"software","idempotency_key":"inline","instruction":"Run this once"}`, project.ID), 201), &item)
	if rt.starts != 0 {
		t.Fatal("draft started compute")
	}
	var a shared.WorkAttempt
	decodeResponse(t, post("/v1/work-items/"+item.ID+"/run", fmt.Sprintf(`{"project_id":%q,"idempotency_key":"run"}`, project.ID), 202), &a)
	for end := time.Now().Add(5 * time.Second); !blobs.interrupted && time.Now().Before(end); {
		s.tickOrchestration(t.Context())
		time.Sleep(10 * time.Millisecond)
	}
	repo := s.workRepository()
	prior, err := repo.Attempt(t.Context(), project.ID, item.ID, a.ID)
	if !blobs.interrupted || err != nil || prior.TaskID == "" || prior.ProjectSaved {
		t.Fatal("expected pending archive", prior, err)
	}
	if busy, err := repo.WorkspaceInUse(t.Context(), a.WorkspaceID); err != nil || !busy {
		t.Fatal("worker released before archive", err)
	}
	waitWorkReview(t, s, project.ID, item.ID)
	after, err := repo.Attempt(t.Context(), project.ID, item.ID, a.ID)
	if err != nil || !after.ProjectSaved || after.TaskID != prior.TaskID {
		t.Fatal("lost receipt", after, err)
	}
	s.now = func() time.Time { return time.Now().Add(2 * time.Hour) }
	s.Reconcile(t.Context())
	worker, err := s.Store.Workspace(t.Context(), a.WorkspaceID)
	if err != nil || worker.State != "STOPPED" {
		t.Fatal("idle worker not released", worker.State, err)
	}
}

func TestPersonalAgentRequiresProjectStorage(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	s.cfg.ProjectFiles = testProjectBlobs{}
	project, cards := sampleForOverview(t, s)
	card := cards[0]
	r := humanRequest(t, s, "alice@example.com", "POST", "/v1/board/"+card.ID+"/start", fmt.Sprintf(`{"project_id":%q,"revision":%d}`, project.ID, card.Revision))
	checkStatus(t, r, 409)
	item, err := s.workRepository().Work(t.Context(), project.ID, card.ID)
	if !strings.Contains(r.Body.String(), "WORKTREE_UNAVAILABLE") || err != nil || item.LatestAttemptID != "" {
		t.Fatal("accepted private-only execution", r.Body, err)
	}
}

func TestDeletedLegacyWorkerResumesOnPersonalAgent(t *testing.T) {
	for _, action := range []string{"continue", "run", "first-message", "board"} {
		t.Run(action, func(t *testing.T) {
			t.Parallel()
			s, rt := setup(t)
			s.cfg.DashboardLocalOperatorToken = "local-operator-token"
			s.cfg.ProjectFiles = testProjectBlobs{}
			project := domainProject(t, s, "old-thread")
			source := doJSON[shared.Workspace](t, s, "POST", "/v1/workspaces", fmt.Sprintf(`{"project_id":%q,"idempotency_key":"old"}`, project.ID), 201)
			input := `"instruction":"Original private research request"`
			if action == "first-message" || action == "board" {
				input = `"empty_thread":true`
			}
			item := createWork(t, s, fmt.Sprintf(`{"project_id":%q,"workspace_id":%q,"kind":"research","idempotency_key":"old-work",%s}`, project.ID, source.ID, input), 201)
			root := "/v1/work-items/" + item.ID
			if action != "first-message" && action != "board" {
				checkStatus(t, request(t, s, "POST", root+"/run", fmt.Sprintf(`{"project_id":%q,"idempotency_key":"original"}`, project.ID)), 202)
				item = waitWorkReview(t, s, project.ID, item.ID)
			}
			if item.AutomaticWorker {
				t.Fatal("fixture must use a legacy worker")
			}
			operator := func(method, path, body string, expected int) *httptest.ResponseRecorder {
				t.Helper()
				res := domainRequest(t, s, s.cfg.DashboardLocalOperatorToken, method, path, body)
				checkStatus(t, res, expected)
				return res
			}
			before := operator("GET", root+"?project_id="+project.ID, "", 200)
			if strings.Contains(before.Body.String(), `"automatic_worker":true`) {
				t.Fatal("live manual worker was replaced")
			}
			checkStatus(t, request(t, s, "POST", "/v1/workspaces/"+source.ID+"/delete", fmt.Sprintf(`{"confirm_id":%q}`, source.ID)), 200)
			rt.projectDir = t.TempDir()
			var view shared.WorkItem
			decodeResponse(t, operator("GET", root+"?project_id="+project.ID, "", 200), &view)
			if !view.AutomaticWorker || view.WorkspaceID != source.ID {
				t.Fatal("missing logical worker or changed historical provenance")
			}
			payload := fmt.Sprintf(`{"project_id":%q,"expected_attempt_id":%q,"instruction":"Next request","idempotency_key":"next"}`, project.ID, item.LatestAttemptID)
			path := root + "/continue"
			retryStatus := 200
			if action == "run" {
				path = root + "/run"
				payload = fmt.Sprintf(`{"project_id":%q,"idempotency_key":"next"}`, project.ID)
				retryStatus = 202
			}
			if action == "board" {
				b, err := s.Store.BoardItem(t.Context(), project.ID, item.ID)
				if err != nil {
					t.Fatal(err)
				}
				path = "/v1/board/" + item.ID + "/start"
				payload = fmt.Sprintf(`{"project_id":%q,"revision":%d}`, project.ID, b.Revision)
			}
			if action == "continue" {
				explicit := fmt.Sprintf(`{"project_id":%q,"workspace_id":%q,"expected_attempt_id":%q,"instruction":"Pinned request","idempotency_key":"pinned"}`, project.ID, source.ID, item.LatestAttemptID)
				operator("POST", path, explicit, 404)
			}
			var next, repeat shared.WorkAttempt
			decodeResponse(t, operator("POST", path, payload, 202), &next)
			decodeResponse(t, operator("POST", path, payload, retryStatus), &repeat)
			if next.WorkspaceID == source.ID || repeat.ID != next.ID {
				t.Fatal("worker was not replaced exactly once")
			}
			updated := waitWorkReview(t, s, project.ID, item.ID)
			if !updated.AutomaticWorker || updated.WorkspaceID != next.WorkspaceID || updated.FileSpace != "worktree" {
				t.Fatal("work was not moved to project storage", updated)
			}
			if action == "continue" {
				files, err := filepath.Glob(filepath.Join(rt.base, next.WorkspaceID, "files/work-requests/context-*.md"))
				if err != nil || len(files) != 1 {
					t.Fatal("missing recovered context", files, err)
				}
				data, err := os.ReadFile(files[0])
				if err != nil || !strings.Contains(string(data), "Original private research request") {
					t.Fatal("original request was lost", err)
				}
			}
		})
	}
}

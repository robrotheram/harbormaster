package api

import (
	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/shared"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func waitWorkReview(t *testing.T, s *Server, project, id string) shared.WorkItem {
	t.Helper()
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); {
		s.tickOrchestration(context.Background())
		item := doJSON[shared.WorkItem](t, s, "GET", "/v1/work-items/"+id+"?project_id="+project, "", 200)
		if item.State == "awaiting_review" {
			return item
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("work did not reach review")
	return shared.WorkItem{}
}

func TestWorkConversationFollowupPreservesHistoryAndDeduplicates(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	s.cfg.SubscriptionGatewayToken = "configured-resolver"
	project := domainProject(t, s, "conversation")
	foreign := domainProject(t, s, "foreign-conversation")
	item := createWork(t, s, `{"project_id":"`+project.ID+`","instruction":"Original private research request","kind":"research","idempotency_key":"conversation"}`, 201)
	root := "/v1/work-items/" + item.ID
	if got := request(t, s, "GET", root+"/instruction?project_id="+project.ID, ""); got.Code != 200 || !strings.Contains(got.Body.String(), "Original private research request") {
		t.Fatal(got.Code, got.Body.String())
	}
	checkStatus(t, request(t, s, "GET", root+"/instruction?project_id="+foreign.ID, ""), 404)
	checkStatus(t, request(t, s, "POST", root+"/run", `{"project_id":"`+project.ID+`","idempotency_key":"first-run"}`), 202)
	item = waitWorkReview(t, s, project.ID, item.ID)
	original := item
	checkStatus(t, request(t, s, "POST", root+"/review", `{"project_id":"`+project.ID+`","accepted":true,"expected_attempt_id":"`+item.LatestAttemptID+`"}`), 200)
	body := `{"project_id":"` + project.ID + `","instruction":"Add a private comparison experiment","expected_attempt_id":"` + item.LatestAttemptID + `","idempotency_key":"followup-one"}`
	s.cfg.RequireAgentSelection = true
	if got := request(t, s, "POST", root+"/continue", body); got.Code != 409 || !strings.Contains(got.Body.String(), "AGENT_SELECTION_REQUIRED") {
		t.Fatal("missing selection was not reported", got.Code, got.Body.String())
	}
	s.cfg.RequireAgentSelection = false
	var next shared.WorkAttempt
	for _, status := range []int{202, 200} {
		got := request(t, s, "POST", root+"/continue", body)
		if got.Code != status || json.Unmarshal(got.Body.Bytes(), &next) != nil {
			t.Fatal(got.Code, got.Body.String())
		}
	}
	if next.ParentAttemptID != original.LatestAttemptID || next.WorkspaceID != original.WorkspaceID || next.SpecificationPath == original.SpecificationPath {
		t.Fatal("followup lost provenance", next)
	}
	if got := request(t, s, "GET", root+"/instruction?project_id="+project.ID+"&revision=first", ""); got.Code != 200 || !strings.Contains(got.Body.String(), "Original private research request") {
		t.Fatal("first request changed after follow-up", got.Code, got.Body.String())
	}
	content, err := os.ReadFile(filepath.Join(rt.base, item.WorkspaceID, "files", next.SpecificationPath))
	if err != nil || !strings.Contains(string(content), original.SpecificationPath) || !strings.Contains(string(content), "Add a private comparison experiment") {
		t.Fatal("private followup missing", err)
	}
	if !strings.HasPrefix(string(content), "Continue the same work in this workspace.") ||
		!strings.Contains(string(content), "Answer the current request directly when self-contained.") ||
		!strings.HasSuffix(string(content), "\n\nCurrent request:\nAdd a private comparison experiment") ||
		strings.Contains(string(content), "sensitive-result-marker") {
		t.Fatal("follow-up must preserve the message boundary without forcing context replay")
	}
	// The new request references a private snapshot containing both sides of
	// the earlier turn, not just the original specification.
	contextFiles, err := filepath.Glob(filepath.Join(rt.base, item.WorkspaceID, "files", "work-requests", "context-*.md"))
	if err != nil || len(contextFiles) != 1 {
		t.Fatal("missing private conversation context", contextFiles, err)
	}
	contextBody, err := os.ReadFile(contextFiles[0])
	if err != nil || !strings.Contains(string(contextBody), "Original private research request") || !strings.Contains(string(contextBody), "# Agent reply\n\nsensitive-result-marker") || !strings.Contains(string(content), filepath.Base(contextFiles[0])) {
		t.Fatal("followup omitted prior conversation", err)
	}
	checkStatus(t, request(t, s, "POST", root+"/continue", strings.Replace(body, "private comparison", "different comparison", 1)), 409)
	checkStatus(t, request(t, s, "POST", root+"/continue", strings.Replace(body, "followup-one", "stale-followup", 1)), 409)
	checkStatus(t, request(t, s, "POST", root+"/continue", strings.Replace(body, project.ID, foreign.ID, 1)), 404)
	// Instructions and feedback must not leak into central work metadata.
	for _, table := range []string{"work_items", "work_attempts"} {
		rows, err := s.Store.DB.Query(`SELECT metadata FROM ` + table)
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var data string
			if err = rows.Scan(&data); err != nil {
				t.Fatal(err)
			}
			if strings.Contains(data, "private comparison") || strings.Contains(data, "Original private") {
				t.Fatal("private text in central metadata")
			}
		}
		rows.Close()
	}
	item = waitWorkReview(t, s, project.ID, item.ID)
	repo := orchestration.Repository{DB: s.Store.DB}
	attempts, err := repo.Attempts(context.Background(), project.ID, item.ID)
	if err != nil || len(attempts) != 2 {
		t.Fatal(attempts, err)
	}
	for _, a := range attempts {
		if a.ID == original.LatestAttemptID && (a.SpecificationPath != original.SpecificationPath || a.ReviewState != "accepted") {
			t.Fatal("earlier accepted result lost", a)
		}
		if a.ID == next.ID {
			next = a
		}
	}
	// The episode filter must exclude the original request on this same worker.
	got := request(t, s, "GET", "/v1/workspaces/"+item.WorkspaceID+"/history?episode="+next.TaskID, "")
	checkStatus(t, got, 200)
	var snapshot struct {
		Page shared.HistoryPage `json:"page"`
	}
	if json.Unmarshal(got.Body.Bytes(), &snapshot) != nil || len(snapshot.Page.Records) == 0 {
		t.Fatal(got.Body.String())
	}
	for _, record := range snapshot.Page.Records {
		if record.EpisodeID != next.TaskID {
			t.Fatal("unrelated task exposed", record.EpisodeID)
		}
	}
	if got = request(t, s, "GET", "/v1/workspaces/"+item.WorkspaceID+"/history?episode=../bad", ""); got.Code != 400 {
		t.Fatal("invalid episode accepted", got.Code)
	}
	if got = request(t, s, "POST", root+"/review", `{"project_id":"`+project.ID+`","accepted":true,"expected_attempt_id":"`+original.LatestAttemptID+`"}`); got.Code != 409 {
		t.Fatal("stale review accepted", got.Code)
	}
}

type followupLostAck struct {
	*embeddedRuntime
	lose bool
}

func (rt *followupLostAck) Agent(ctx context.Context, id, method, path string, b []byte) (int, []byte, error) {
	status, reply, err := rt.embeddedRuntime.Agent(ctx, id, method, path, b)
	if rt.lose && path == "/v1/files/write-new" && status == 201 {
		rt.lose = false
		return 0, nil, fmt.Errorf("lost file publication acknowledgement")
	}
	return status, reply, err
}
func TestWorkConversationRecoversPrivatePublicationAndRefusesActiveRevision(t *testing.T) {
	t.Parallel()
	s, base := setup(t)
	project := domainProject(t, s, "followup-recovery")
	var item shared.WorkItem
	got := request(t, s, "POST", "/v1/work-items", `{"project_id":"`+project.ID+`","instruction":"Private original","kind":"software","idempotency_key":"initial"}`)
	if got.Code != 201 || json.Unmarshal(got.Body.Bytes(), &item) != nil {
		t.Fatal(got.Code, got.Body.String())
	}
	root := "/v1/work-items/" + item.ID
	got = request(t, s, "POST", root+"/run", `{"project_id":"`+project.ID+`","idempotency_key":"run"}`)
	var first shared.WorkAttempt
	decodeResponse(t, got, &first)
	body := `{"project_id":"` + project.ID + `","instruction":"Private follow-up","expected_attempt_id":"` + first.ID + `","idempotency_key":"revision"}`
	if got = request(t, s, "POST", root+"/continue", body); got.Code != 409 {
		t.Fatal("active revision accepted", got.Code)
	}
	item = waitWorkReview(t, s, project.ID, item.ID)
	s.Runtime = &followupLostAck{embeddedRuntime: base, lose: true}
	if got = request(t, s, "POST", root+"/continue", body); got.Code != 503 {
		t.Fatal("lost acknowledgement not simulated", got.Code)
	}
	if got = request(t, s, "POST", root+"/continue", body); got.Code != 202 {
		t.Fatal("publication retry failed", got.Code, got.Body.String())
	}
	if got = request(t, s, "POST", root+"/continue", body); got.Code != 200 {
		t.Fatal("acceptance retry failed", got.Code, got.Body.String())
	}
	repo := orchestration.Repository{DB: s.Store.DB}
	attempts, err := repo.Attempts(context.Background(), project.ID, item.ID)
	if err != nil || len(attempts) != 2 {
		t.Fatal("duplicate followup", attempts, err)
	}
	for _, a := range attempts {
		if a.ID == first.ID && a.ReviewState != "changes_requested" {
			t.Fatal("feedback decision missing", a)
		}
	}
}

func TestFirstInstructionRecoversFromRetryAfterWorkerStops(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	project := domainProject(t, s, "retry-title")
	item := createWork(t, s, `{"project_id":"`+project.ID+`","instruction":"Original title after retry","kind":"research","idempotency_key":"retry-title"}`, 201)
	root := "/v1/work-items/" + item.ID
	checkStatus(t, request(t, s, "POST", root+"/run", `{"project_id":"`+project.ID+`","idempotency_key":"retry"}`), 202)
	item = waitWorkReview(t, s, project.ID, item.ID)
	checkStatus(t, request(t, s, "POST", "/v1/workspaces/"+item.WorkspaceID+"/stop", `{"idempotency_key":"stop"}`), 200)
	s.cfg.ProjectFiles = nil // Legacy threads only have the worker and its cached history.
	repo := s.workRepository()
	retry, err := repo.Attempt(t.Context(), project.ID, item.ID, item.LatestAttemptID)
	if err != nil || retry.TaskID == "" {
		t.Fatal(retry, err)
	}
	// An earlier dispatch failed before the worker assigned a task ID.
	failed := retry
	failed.ID, failed.State, failed.TaskID = "attempt_failed", "failed", ""
	failed.CreatedAt = retry.CreatedAt.Add(-time.Minute)
	insert := func(a shared.WorkAttempt) {
		t.Helper()
		data, err := json.Marshal(a)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = repo.DB.ExecContext(t.Context(), `INSERT INTO work_attempts(id,work_item_id,project_id,workspace_id,delivery_key,metadata) VALUES($1,$2,$3,$4,$1,$5)`, a.ID, item.ID, project.ID, a.WorkspaceID, string(data)); err != nil {
			t.Fatal(err)
		}
	}
	insert(failed)
	starts := rt.starts
	url := root + "/instruction?project_id=" + project.ID + "&revision=first"
	got := request(t, s, "GET", url, "")
	if got.Code != 200 || !strings.Contains(got.Body.String(), "Original title after retry") || !strings.Contains(got.Header().Get("Cache-Control"), "no-store") {
		t.Fatal(got.Code, got.Body.String())
	}
	// A different original request must not borrow the later message as its title.
	failed.ID, failed.SpecificationDigest = "attempt_older", strings.Repeat("a", 64)
	failed.CreatedAt = failed.CreatedAt.Add(-time.Minute)
	insert(failed)
	checkStatus(t, request(t, s, "GET", url, ""), 409)
	if rt.starts != starts {
		t.Fatal("title lookup started a worker")
	}
}

func TestMoveWorkConversationFromStoppedWorker(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	project := domainProject(t, s, "portable-conversation")
	foreign := domainProject(t, s, "foreign-conversation-worker")
	createWorker := func(projectID, key string) shared.Workspace {
		t.Helper()
		var ws shared.Workspace
		res := request(t, s, "POST", "/v1/workspaces", fmt.Sprintf(`{"project_id":%q,"idempotency_key":%q}`, projectID, key))
		if res.Code != 201 || json.Unmarshal(res.Body.Bytes(), &ws) != nil {
			t.Fatal(res.Code, res.Body.String())
		}
		return ws
	}
	target := createWorker(project.ID, "target")
	openWorker := createWorker(project.ID, "internet-open")
	openWorker.Connections = &shared.ConnectionPolicy{Mode: "open"}
	if err := s.Store.Save(t.Context(), openWorker); err != nil {
		t.Fatal(err)
	}
	foreignWorker := createWorker(foreign.ID, "foreign")
	created := request(t, s, "POST", "/v1/work-items", fmt.Sprintf(`{"project_id":%q,"instruction":"Original message for handoff","kind":"research","idempotency_key":"handoff"}`, project.ID))
	var item shared.WorkItem
	if created.Code != 201 || json.Unmarshal(created.Body.Bytes(), &item) != nil {
		t.Fatal(created.Code, created.Body.String())
	}
	path := "/v1/work-items/" + item.ID
	run := request(t, s, "POST", path+"/run", fmt.Sprintf(`{"project_id":%q,"idempotency_key":"run"}`, project.ID))
	checkStatus(t, run, 202)
	item = waitWorkReview(t, s, project.ID, item.ID)
	repo := orchestration.Repository{DB: s.Store.DB}
	prior, err := repo.Attempt(context.Background(), project.ID, item.ID, item.LatestAttemptID)
	if err != nil || prior.TaskID == "" {
		t.Fatal(prior, err)
	}
	source := "/v1/workspaces/" + item.WorkspaceID
	checkStatus(t, request(t, s, "POST", source+"/stop", `{"idempotency_key":"stop"}`), 200)
	// Recreate the API service so the assertions use the durable cache.
	s = New(s.Store, rt, s.cfg)
	initialStarts := rt.starts
	historyPath := path + "/attempts/" + prior.ID + "/history?project_id=" + project.ID
	for _, route := range []string{historyPath, source + "/history", path + "/instruction?project_id=" + project.ID} {
		res := request(t, s, "GET", route, "")
		if res.Code != 200 || !strings.Contains(res.Body.String(), "Original message for handoff") {
			t.Fatal(route, res.Code, res.Body.String())
		}
	}
	result := request(t, s, "GET", source+"/tasks/"+prior.TaskID+"/result?limit=65536&no_start=1", "")
	if result.Code != 409 || rt.starts != initialStarts {
		t.Fatal("reading history started the source", result.Code, rt.starts)
	}
	moveBody := func(worker, key string) string {
		return fmt.Sprintf(`{"project_id":%q,"workspace_id":%q,"instruction":"Continue elsewhere","expected_attempt_id":%q,"idempotency_key":%q}`, project.ID, worker, prior.ID, key)
	}
	checkStatus(t, request(t, s, "POST", path+"/continue", moveBody(foreignWorker.ID, "foreign")), 404)
	if res := request(t, s, "POST", path+"/continue", moveBody(openWorker.ID, "move-open")); res.Code != 403 ||
		!strings.Contains(res.Body.String(), "OPEN_WORKER_TRANSFER_DENIED") || rt.starts != initialStarts {
		t.Fatal("internet-open move accepted or started the target", res.Code, res.Body.String(), rt.starts)
	}
	var next shared.WorkAttempt
	for _, status := range []int{202, 200} {
		res := request(t, s, "POST", path+"/continue", moveBody(target.ID, "move"))
		if res.Code != status || json.Unmarshal(res.Body.Bytes(), &next) != nil {
			t.Fatal(res.Code, res.Body.String())
		}
	}
	if next.ParentAttemptID != prior.ID || next.WorkspaceID != target.ID || rt.starts != initialStarts+1 || rt.managers[item.WorkspaceID] != nil {
		t.Fatal("move lost provenance or started the wrong worker", next, rt.starts)
	}
	root := filepath.Join(rt.base, target.ID, "files")
	files, err := filepath.Glob(filepath.Join(root, "work-requests", "context-*.md"))
	if err != nil || len(files) != 1 {
		t.Fatal(files, err)
	}
	prompt, err := os.ReadFile(filepath.Join(root, next.SpecificationPath))
	if err != nil || !strings.Contains(string(prompt), filepath.Base(files[0])) {
		t.Fatal("specification omitted the handoff", err)
	}
	handoff, err := os.ReadFile(files[0])
	if err != nil || !strings.Contains(string(handoff), "Original message for handoff") || !strings.Contains(string(handoff), "sensitive-result-marker") {
		t.Fatal("handoff omitted the prior conversation", err)
	}
	current := waitWorkReview(t, s, project.ID, item.ID)
	if current.WorkspaceID != target.ID {
		t.Fatal("work did not run on new worker", current)
	}
	s.Reconcile(context.Background())
	checkStatus(t, request(t, s, "POST", source+"/delete", fmt.Sprintf(`{"confirm_id":%q}`, item.WorkspaceID)), 200)
	if res := request(t, s, "GET", historyPath, ""); res.Code != 200 || !strings.Contains(res.Body.String(), "Original message for handoff") {
		t.Fatal("deleted worker's attempt lost history", res.Code, res.Body.String())
	}
	audit := "/v1/projects/" + project.ID + "/audit-history?kind=user.message"
	if res := request(t, s, "GET", audit, ""); res.Code != 200 || !strings.Contains(res.Body.String(), "Original message for handoff") || !strings.Contains(res.Body.String(), "Continue elsewhere") {
		t.Fatal("project audit did not combine workers", res.Code, res.Body.String())
	}
	s.cfg.ProjectTokens = map[string]string{"foreign-token": foreign.ID}
	if res := domainRequest(t, s, "foreign-token", "GET", audit, ""); res.Code != 404 {
		t.Fatal("project audit crossed project boundary", res.Code)
	}
}

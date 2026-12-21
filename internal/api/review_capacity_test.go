package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/workspace"
)

type reviewCapacityRuntime struct {
	*embeddedRuntime
	unavailable string
	reads       int
	afterRead   func()
}

func (rt *reviewCapacityRuntime) BrowseProject(_ context.Context, _ string, input shared.ProjectBrowseRequest) (int, []byte, error) {
	rt.reads++
	if input.Checkout == rt.unavailable {
		return 503, nil, nil
	}
	w := httptest.NewRecorder()
	workspace.BrowseProjectMode(rt.projectDir, "project-browse-read", input, w)
	if rt.afterRead != nil {
		rt.afterRead()
	}
	return w.Code, w.Body.Bytes(), nil
}

func capacityProject(t *testing.T, users ...string) (*Server, *reviewCapacityRuntime, string) {
	t.Helper()
	s, base := setup(t)
	base.projectDir = t.TempDir()
	rt := &reviewCapacityRuntime{embeddedRuntime: base}
	s.Runtime = rt
	s.cfg.ProjectFiles = testProjectBlobs{}
	project := domainProject(t, s, "review-capacity")
	for _, email := range users {
		root := "/v1/projects/" + project.ID
		checkStatus(t, request(t, s, "POST", root+"/members", fmt.Sprintf(`{"email":%q,"role":"member","revision":0,"action":"invite"}`, email)), 200)
		checkStatus(t, humanRequest(t, s, email, "POST", root+"/accept-invitation", `{"revision":1}`), 200)
	}
	return s, rt, project.ID
}

func planCapacityTask(t *testing.T, s *Server, project, email, key string) func(int) shared.WorkAttempt {
	t.Helper()
	result := humanRequest(t, s, email, "POST", "/v1/board", fmt.Sprintf(`{"project_id":%q,"title":"Build a feature","kind":"software","idempotency_key":%q}`, project, key))
	checkStatus(t, result, 201)
	var card boardCard
	decodeResponse(t, result, &card)
	return func(status int) shared.WorkAttempt {
		t.Helper()
		response := humanRequest(t, s, email, "POST", "/v1/board/"+card.ID+"/start", fmt.Sprintf(`{"project_id":%q,"revision":%d}`, project, card.Revision))
		checkStatus(t, response, status)
		var a shared.WorkAttempt
		if status < 300 {
			decodeResponse(t, response, &a)
		}
		return a
	}
}

func TestFifthDeveloperStartsWhileFourReviewsStayAccessible(t *testing.T) {
	t.Parallel()
	users := []string{"alice@example.com", "bob@example.com", "carla@example.com", "dan@example.com", "evan@example.com"}
	s, rt, project := capacityProject(t, users...)
	var reviews []shared.WorkItem
	for i, user := range users[:4] {
		a := planCapacityTask(t, s, project, user, fmt.Sprintf("feature-%d", i))(202)
		item := waitWorkReview(t, s, project, a.WorkItemID)
		if err := os.WriteFile(filepath.Join(rt.projectDir, "worktrees", item.ID, "review.txt"), []byte("retained"), 0600); err != nil {
			t.Fatal(err)
		}
		reviews = append(reviews, item)
	}
	first := reviews[0]
	incoming := users[4]
	created := humanRequest(t, s, incoming, "POST", "/v1/workspaces", fmt.Sprintf(`{"project_id":%q,"project_agent":true}`, project))
	checkStatus(t, created, 201)
	var next shared.Workspace
	decodeResponse(t, created, &next)
	ownerPath := "/v1/workspaces/" + first.WorkspaceID
	checkStatus(t, humanRequest(t, s, incoming, "GET", ownerPath, ""), 404)
	readiness := humanRequest(t, s, incoming, "GET", "/v1/workspaces/"+next.ID+"/start-readiness", "")
	checkStatus(t, readiness, 200)
	if !strings.Contains(readiness.Body.String(), "REVIEW_CAPACITY_AVAILABLE") || strings.Contains(readiness.Body.String(), first.WorkspaceID) || rt.reads != 0 || rt.starts != 4 {
		t.Fatal("readiness should report only potential capacity and stay read-only", readiness.Body)
	}
	start := planCapacityTask(t, s, project, incoming, "feature-five")
	a := start(202)
	if a.WorkspaceID != next.ID || start(200).ID != a.ID || rt.reads != 1 || rt.starts != 5 {
		t.Fatal("expected one release, one start and an idempotent retry")
	}
	for i, item := range reviews {
		ws, err := s.Store.Workspace(t.Context(), item.WorkspaceID)
		if err != nil || (ws.State == "STOPPED") != (i == 0) {
			t.Fatal("only the oldest idle worker should stop", i, ws.State, err)
		}
		after, err := s.workRepository().Work(t.Context(), project, item.ID)
		if err != nil || after.State != "awaiting_review" || after.LatestAttemptID != item.LatestAttemptID {
			t.Fatal("lost open review", i, err)
		}
	}
	logs := humanRequest(t, s, users[0], "GET", ownerPath+"/logs", "")
	checkStatus(t, logs, 200)
	if !strings.Contains(logs.Body.String(), "workspace.review_released") {
		t.Fatal("missing release event", logs.Body)
	}
	checkStatus(t, humanRequest(t, s, incoming, "GET", ownerPath+"/logs", ""), 404)
	result := humanRequest(t, s, incoming, "GET", "/v1/work-items/"+first.ID+"/attempts/"+first.LatestAttemptID+"/result?project_id="+project, "")
	checkStatus(t, result, 404)
	result = humanRequest(t, s, users[0], "GET", "/v1/work-items/"+first.ID+"/attempts/"+first.LatestAttemptID+"/result?project_id="+project, "")
	checkStatus(t, result, 200)
	diff := humanRequest(t, s, incoming, "POST", "/v1/projects/"+project+"/checkouts/"+first.ID+"/repository", `{"review":{"action":"approval-preview"}}`)
	checkStatus(t, diff, 200)
	if !strings.Contains(result.Body.String(), "sensitive-result-marker") || !strings.Contains(diff.Body.String(), "review.txt") || rt.starts != 5 {
		t.Fatal("result and diff should remain available without restarting compute")
	}
}

func TestReviewReleaseProtectsAllCheckoutsAndRechecksActivity(t *testing.T) {
	t.Parallel()
	const owner, next = "alice@example.com", "bob@example.com"
	s, rt, project := capacityProject(t, owner, next)
	s.cfg.Limits.Memory = s.cfg.WorkspaceMemory
	a := planCapacityTask(t, s, project, owner, "first")(202)
	waitWorkReview(t, s, project, a.WorkItemID)
	repo := s.workRepository()
	if _, err := repo.ReviewRevisionBy(t.Context(), project, a.WorkItemID, "changes_requested", a.ID, "operator", "Revise this", s.now()); err != nil {
		t.Fatal(err)
	}
	b := planCapacityTask(t, s, project, owner, "second")(202)
	waitWorkReview(t, s, project, b.WorkItemID)
	start := planCapacityTask(t, s, project, next, "third")
	ws, err := s.Store.Workspace(t.Context(), a.WorkspaceID)
	if err != nil || b.WorkspaceID != ws.ID {
		t.Fatal("expected both pending reviews on the same agent", err)
	}
	s.Runtime = rt.embeddedRuntime
	start(429)
	s.Runtime = rt
	s.cfg.Limits.Memory = s.cfg.WorkspaceMemory / 2
	start(429) // Giving up this worker would still not fit the new allocation.
	s.cfg.Limits.Memory = s.cfg.WorkspaceMemory
	unlock := s.operations.Lock("work:" + a.WorkItemID)
	start(429)
	unlock()
	rt.jobs = 1
	start(429)
	rt.jobs = 0
	rt.unknown = true
	start(429)
	rt.unknown = false
	disabled := 0
	ws.IdleTimeoutMinutes = &disabled
	if err := s.Store.Save(t.Context(), ws); err != nil {
		t.Fatal(err)
	}
	start(429)
	ws.IdleTimeoutMinutes = nil
	if err := s.Store.Save(t.Context(), ws); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.DB.ExecContext(t.Context(), "UPDATE work_attempts SET active_workspace=$1 WHERE id=$2", ws.ID, b.ID); err != nil {
		t.Fatal(err)
	}
	start(429)
	if _, err := repo.DB.ExecContext(t.Context(), "UPDATE work_attempts SET active_workspace=NULL WHERE id=$1", b.ID); err != nil {
		t.Fatal(err)
	}
	prior, err := repo.Attempt(t.Context(), project, a.WorkItemID, a.ID)
	if err != nil || !prior.ProjectSaved {
		t.Fatal("missing saved attempt", err)
	}
	setSaved := func(saved bool) {
		t.Helper()
		prior.ProjectSaved = saved
		raw, err := json.Marshal(prior)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := repo.DB.ExecContext(t.Context(), "UPDATE work_attempts SET metadata=$1 WHERE id=$2", string(raw), a.ID); err != nil {
			t.Fatal(err)
		}
	}
	setSaved(false)
	start(429)
	setSaved(true)
	agent := humanRequest(t, s, next, "POST", "/v1/workspaces", fmt.Sprintf(`{"project_id":%q,"project_agent":true}`, project))
	checkStatus(t, agent, 200)
	var cold shared.Workspace
	decodeResponse(t, agent, &cold)
	cold, err = s.Store.Workspace(t.Context(), cold.ID)
	if err != nil {
		t.Fatal(err)
	}
	foreign := cold
	foreign.ProjectID = "default"
	if _, err := s.Store.ReviewAgentForCapacity(t.Context(), foreign, ws.ID, s.cfg.Limits); err == nil {
		t.Fatal("cross-project worker considered for release")
	}
	if err := s.Service.ObserveTask(t.Context(), &cold); !errors.Is(err, shared.ErrQuotaExceeded) {
		t.Fatal("polling must not displace another worker", err)
	}
	if rt.reads != 0 {
		t.Fatal("ineligible workers should never invoke the checkout reader")
	}
	rt.unavailable = a.WorkItemID
	start(429)
	rt.unavailable = ""
	rt.afterRead = func() { rt.jobs = 1 }
	start(429)
	if rt.jobs == 0 || rt.starts != 1 {
		t.Fatal("a job that appeared during checkout verification must prevent stopping")
	}
	rt.afterRead = nil
	rt.jobs = 0
	start(202)
	if rt.starts != 2 {
		t.Fatal("eligible worker did not release its slot")
	}
}

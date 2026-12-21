package api

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/shared"
)

func TestWorktreeReviewWriteAuthorization(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	project := domainProject(t, s, "worktree-review")
	path := "/v1/projects/" + project.ID
	const member = "reader@example.com"
	checkStatus(t, request(t, s, "POST", path+"/members", `{"email":"reader@example.com","role":"member","revision":0,"action":"invite"}`), 200)
	if got := humanRequest(t, s, member, "POST", path+"/accept-invitation", `{"revision":1}`); got.Code != 200 {
		t.Fatal(got.Code, got.Body)
	}
	repo := orchestration.Repository{DB: s.Store.DB}
	item, _, err := repo.CreateWork(t.Context(), shared.WorkItem{ProjectID: project.ID, WorkspaceID: "ws_review", ControllerID: "user_owner", Kind: "research", FileSpace: "worktree"}, "review")
	if err != nil {
		t.Fatal(err)
	}
	endpoint := path + "/checkouts/" + item.ID + "/repository"
	for _, action := range []string{"commit", "merge", "merge-all"} {
		body := `{"review":{"action":"` + action + `","version":"` + strings.Repeat("a", 64) + `"}}`
		if got := humanRequest(t, s, member, "POST", endpoint, body); got.Code != 403 || !strings.Contains(got.Body.String(), "AGENT_CONTROLLER_REQUIRED") {
			t.Fatal(got.Code, got.Body)
		}
		if got := humanRequest(t, s, "outside@example.com", "POST", endpoint, body); got.Code != 404 {
			t.Fatal(got.Code, got.Body)
		}
		checkStatus(t, request(t, s, "POST", path+"/checkouts/main/repository", body), 400)
	}
	item.State = "running"
	b, _ := json.Marshal(item)
	if _, err := s.Store.DB.ExecContext(t.Context(), "UPDATE work_items SET metadata=$1 WHERE id=$2", string(b), item.ID); err != nil {
		t.Fatal(err)
	}
	body := `{"review":{"action":"commit","version":"` + strings.Repeat("a", 64) + `"}}`
	if got := request(t, s, "POST", endpoint, body); got.Code != 409 || !strings.Contains(got.Body.String(), "WORKTREE_RUN_ACTIVE") {
		t.Fatal(got.Code, got.Body)
	}
	// An eligible reviewer who does not control the thread may evaluate a candidate
	// with pending changes. Approval must only read Git.
	item.State = "awaiting_review"
	item.LatestAttemptID = "attempt_review"
	b, _ = json.Marshal(item)
	if _, err = s.Store.DB.ExecContext(t.Context(), "UPDATE work_items SET metadata=$1 WHERE id=$2", string(b), item.ID); err != nil {
		t.Fatal(err)
	}
	f := &finishReviewRuntime{embeddedRuntime: rt, status: 409}
	s.Runtime = f
	body = `{"review":{"action":"approve","attempt":"attempt_review","version":"` + strings.Repeat("a", 64) + `"}}`
	if got := humanRequest(t, s, member, "POST", endpoint, body); got.Code != 409 || f.lastAction != "approval-preview" {
		t.Fatal(got.Code, got.Body, f.lastAction)
	}

}

// Exercise the same isolated-reader response path used when a worker is stopped.
type finishReviewRuntime struct {
	*embeddedRuntime
	status     int
	calls      int
	lastAction string
	version    string
}

func (rt *finishReviewRuntime) BrowseProject(_ context.Context, _ string, in shared.ProjectBrowseRequest) (int, []byte, error) {
	rt.calls++
	rt.lastAction = in.Query.Review.Action
	if rt.status != 200 {
		return 409, []byte(`{"code":"WORKTREE_REVIEW_CHANGED"}`), nil
	}
	version := in.Query.Review.Version
	if in.Query.Review.Action == "approval-preview" {
		if version != "" || in.Query.Review.Attempt != "" || in.Query.Review.Message != "" {
			return 400, nil, nil
		}
		version = rt.version
		if version == "" {
			version = strings.Repeat("a", 64)
		}
	}
	if in.Query.Review.Action == "approve" && rt.version != "" && version != rt.version {
		return 409, []byte(`{"code":"WORKTREE_REVIEW_CHANGED"}`), nil
	}
	data, err := json.Marshal(shared.RepositoryView{Review: &shared.WorktreeReview{Version: version, Uncommitted: true}})
	return 200, data, err
}

func TestFinishTaskAfterRepositoryAction(t *testing.T) {
	t.Parallel()
	for action, state := range map[string]string{"discard": "closed", "approve": "awaiting_review"} {
		t.Run(action, func(t *testing.T) {
			s, rt := setup(t)
			project := domainProject(t, s, "finish")
			f := &finishReviewRuntime{embeddedRuntime: rt, status: 409}
			s.Runtime = f
			repo := orchestration.Repository{DB: s.Store.DB}
			item, _, err := repo.CreateWork(t.Context(), shared.WorkItem{ProjectID: project.ID, WorkspaceID: "ws_review", Kind: "research", FileSpace: "worktree"}, "finish")
			if err != nil {
				t.Fatal(err)
			}
			item.State = "awaiting_review"
			item.LatestAttemptID = "attempt_finish"
			if action == "discard" {
				item.ReviewerID = "user_sam"
			}
			b, _ := json.Marshal(item)
			if _, err = repo.DB.ExecContext(t.Context(), "UPDATE work_items SET metadata=$1 WHERE id=$2", string(b), item.ID); err != nil {
				t.Fatal(err)
			}
			a := shared.WorkAttempt{ID: item.LatestAttemptID, WorkItemID: item.ID, WorkspaceID: item.WorkspaceID}
			b, _ = json.Marshal(a)
			if _, err = repo.DB.ExecContext(t.Context(), `INSERT INTO work_attempts(id,work_item_id,project_id,workspace_id,delivery_key,metadata) VALUES($1,$2,$3,$4,$5,$6)`, a.ID, item.ID, project.ID, item.WorkspaceID, "finish", string(b)); err != nil {
				t.Fatal(err)
			}
			endpoint := "/v1/projects/" + project.ID + "/checkouts/" + item.ID + "/repository"
			body := `{"review":{"action":"` + action + `","attempt":"attempt_finish","version":"` + strings.Repeat("a", 64) + `"}}`
			if got := request(t, s, "POST", endpoint, strings.Replace(body, "attempt_finish", "attempt_old", 1)); got.Code != 409 || f.calls != 0 {
				t.Fatal(got.Code, got.Body)
			}
			if got := request(t, s, "POST", endpoint, body); got.Code != 409 || f.calls != 1 {
				t.Fatal(got.Code, got.Body)
			}
			stored, err := repo.Work(t.Context(), project.ID, item.ID)
			if err != nil || stored.State != "awaiting_review" {
				t.Fatal(stored, err)
			}
			plain := request(t, s, "POST", "/v1/work-items/"+item.ID+"/review", `{"project_id":"`+project.ID+`","expected_attempt_id":"attempt_finish","accepted":true}`)
			if plain.Code != 409 || !strings.Contains(plain.Body.String(), "WORKTREE_APPROVAL_REQUIRED") {
				t.Fatal(plain.Code, plain.Body)
			}
			f.status = 200
			if got := request(t, s, "POST", endpoint, body); got.Code != 200 || f.calls != 2 {
				t.Fatal(got.Code, got.Body)
			}
			stored, err = repo.Work(t.Context(), project.ID, item.ID)
			if action == "approve" {
				if stored.Approval == nil || stored.Approval.Reviewer != "operator" || f.lastAction != "approval-preview" {
					t.Fatal(stored.Approval, f.lastAction)
				}
				checkStatus(t, request(t, s, "POST", endpoint, strings.Replace(body, `"approve"`, `"integrate"`, 1)), 200)
				integrated, err := repo.Work(t.Context(), project.ID, item.ID)
				if err != nil || integrated.State != "completed" || integrated.Approval.IntegratedAt == nil {
					t.Fatal(err, integrated)
				}
			}
			if err != nil || stored.State != state {
				t.Fatal(stored, err)
			}
		})
	}
}

func TestIndependentWorktreeApprovalGatesIntegration(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	project := domainProject(t, s, "two-members")
	path := "/v1/projects/" + project.ID
	const owner, reviewer = "maya@example.com", "sam@example.com"
	const ownerID, reviewerID = "user_maya_example_com", "user_sam_example_com"
	for _, email := range []string{owner, reviewer} {
		checkStatus(t, request(t, s, "POST", path+"/members", fmt.Sprintf(`{"email":%q,"role":"member","revision":0,"action":"invite"}`, email)), 200)
		checkStatus(t, humanRequest(t, s, email, "POST", path+"/accept-invitation", `{"revision":1}`), 200)
	}
	repo := s.workRepository()
	item, _, err := repo.CreateWork(t.Context(), shared.WorkItem{ProjectID: project.ID, WorkspaceID: "ws_review", ControllerID: ownerID, ReviewerID: reviewerID, Kind: "software", FileSpace: "worktree"}, "two-members")
	if err != nil {
		t.Fatal(err)
	}
	before := item
	item.State = "awaiting_review"
	item.LatestAttemptID = "attempt_candidate"
	if err := repo.ReplaceWork(t.Context(), before, item); err != nil {
		t.Fatal(err)
	}
	a := shared.WorkAttempt{ID: item.LatestAttemptID, WorkItemID: item.ID, WorkspaceID: item.WorkspaceID, State: "awaiting_review"}
	b, _ := json.Marshal(a)
	if _, err := repo.DB.ExecContext(t.Context(), `INSERT INTO work_attempts(id,work_item_id,project_id,workspace_id,delivery_key,metadata) VALUES($1,$2,$3,$4,$5,$6)`, a.ID, item.ID, project.ID, item.WorkspaceID, "two-members", string(b)); err != nil {
		t.Fatal(err)
	}
	endpoint := path + "/checkouts/" + item.ID + "/repository"
	f := &finishReviewRuntime{embeddedRuntime: rt, status: 200, version: strings.Repeat("a", 64)}
	s.Runtime = f
	call := func(who, action, version string, expected int) {
		t.Helper()
		rev := shared.WorktreeReviewRequest{Action: action, Version: version, Attempt: a.ID}
		if action == "merge-all" || action == "merge" {
			rev.Attempt = ""
		}
		if action == "approve" {
			rev.Message = "I observed one refund after a timeout."
		}
		payload, _ := json.Marshal(shared.RepositoryQuery{Review: &rev})
		got := humanRequest(t, s, who, "POST", endpoint, string(payload))
		if got.Code != expected {
			t.Fatalf("%s by %s: %d %s", action, who, got.Code, got.Body)
		}
	}
	required := fmt.Sprintf(`{"project_id":%q,"controller_id":%q,"reviewer_id":"","expected_controller_id":%q,"expected_reviewer_id":%q,"expected_attempt_id":%q}`, project.ID, ownerID, ownerID, reviewerID, a.ID)
	checkStatus(t, humanRequest(t, s, owner, "POST", "/v1/work-items/"+item.ID+"/responsibility", required), 403)
	old := f.version
	for _, action := range []string{"merge", "merge-all", "merge-complete", "complete-clean", "integrate"} {
		call(owner, action, old, 409)
	}
	call(owner, "approve", old, 403)
	call(reviewer, "integrate", old, 403)
	call(reviewer, "discard", old, 403)
	s.cfg.PlatformAdminEmails = map[string]bool{"platform@example.com": true}
	call("platform@example.com", "discard", old, 403)
	call("platform@example.com", "approve", old, 403)
	if f.calls != 0 {
		t.Fatal("unauthorized action reached Git", f.calls)
	}
	discuss := path + "/checkouts/" + item.ID + "/discussion"
	comment := fmt.Sprintf(`{"action":"comment","attempt":%q,"text":"Check retries","blocking":true}`, a.ID)
	checkStatus(t, humanRequest(t, s, reviewer, "POST", discuss, comment), 400)
	comment = strings.Replace(comment, `"blocking":true`, fmt.Sprintf(`"version":%q,"blocking":true`, old), 1)
	checkStatus(t, humanRequest(t, s, reviewer, "POST", discuss, comment), 200)
	threads, _, err := s.Store.ReviewDiscussion(t.Context(), project.ID, item.ID)
	if err != nil || len(threads) != 1 || !threads[0].Blocking {
		t.Fatal(threads, err)
	}
	update := func(action string) {
		t.Helper()
		reason := ""
		if action == "resolve" {
			reason = "Confirmed one refund on retry."
		}
		checkStatus(t, humanRequest(t, s, reviewer, "POST", discuss, fmt.Sprintf(`{"action":%q,"thread":%q,"text":%q}`, action, threads[0].ID, reason)), 200)
	}
	call(reviewer, "approve", old, 409)
	if f.calls != 0 {
		t.Fatal("a blocker should prevent approval before loading the candidate")
	}
	resolve := fmt.Sprintf(`{"action":"resolve","thread":%q,"text":"Confirmed one refund on retry."}`, threads[0].ID)
	checkStatus(t, humanRequest(t, s, owner, "POST", discuss, resolve), 403)
	checkStatus(t, humanRequest(t, s, reviewer, "POST", discuss, fmt.Sprintf(`{"action":"resolve","thread":%q}`, threads[0].ID)), 400)
	update("resolve")
	checkStatus(t, humanRequest(t, s, reviewer, "POST", discuss, resolve), 409)
	threads, _, err = s.Store.ReviewDiscussion(t.Context(), project.ID, item.ID)
	if err != nil || len(threads) != 1 || threads[0].ResolvedBy != reviewerID || len(threads[0].Messages) != 2 {
		t.Fatal(err, threads)
	}
	if m := threads[0].Messages[1]; !m.Resolution || m.Author != reviewerID || m.At.IsZero() || m.Text != "Confirmed one refund on retry." {
		t.Fatal("missing resolution record", m)
	}
	checkStatus(t, humanRequest(t, s, owner, "POST", discuss, strings.Replace(comment, `"blocking":true`, `"blocking":false`, 1)), 200)
	call(reviewer, "approve", old, 200)
	call(reviewer, "approve", old, 200)
	call("platform@example.com", "integrate", old, 403)
	saved, err := repo.Work(t.Context(), project.ID, item.ID)
	if err != nil || saved.State != "awaiting_review" || saved.Approval == nil || saved.Approval.Reviewer != reviewerID || f.lastAction != "approval-preview" {
		t.Fatal(err, saved, f.lastAction)
	}
	// A former member's saved approval must never suffice for integration.
	checkStatus(t, request(t, s, "POST", path+"/members", `{"email":"sam@example.com","role":"member","revision":2,"action":"revoke"}`), 200)
	call(owner, "integrate", old, 409)
	call(reviewer, "approve", old, 404)
	checkStatus(t, request(t, s, "POST", path+"/members", `{"email":"sam@example.com","role":"member","revision":3,"action":"invite"}`), 200)
	checkStatus(t, humanRequest(t, s, reviewer, "POST", path+"/accept-invitation", `{"revision":4}`), 200)

	// Changing the controller invalidates approval, even after handing back.
	handoff := func(from, to string) {
		t.Helper()
		payload := fmt.Sprintf(`{"project_id":%q,"controller_id":%q,"reviewer_id":%q,"expected_controller_id":%q,"expected_reviewer_id":%q,"expected_attempt_id":%q}`, project.ID, to, reviewerID, from, reviewerID, a.ID)
		checkStatus(t, humanRequest(t, s, owner, "POST", "/v1/work-items/"+item.ID+"/responsibility", payload), 200)
	}
	handoff(ownerID, "")
	handoff("", ownerID)
	call(owner, "integrate", old, 409)
	call(reviewer, "approve", old, 200)
	update("reopen")
	beforeBlockedMerge := f.calls
	call(owner, "integrate", old, 409)
	if f.calls != beforeBlockedMerge {
		t.Fatal("reopened blocker did not prevent integration")
	}
	update("resolve")
	f.version = strings.Repeat("b", 64)
	call(owner, "integrate", old, 409)
	call(owner, "integrate", f.version, 409)
	call(reviewer, "approve", old, 409)
	// A different version cannot retire an objection. Reopening it even after
	// approval must also protect the integration of the new version.
	update("reopen")
	call(reviewer, "approve", f.version, 409)
	handoff(ownerID, "")
	handoff("", ownerID)
	call(reviewer, "approve", f.version, 409)
	update("resolve")
	call(reviewer, "approve", f.version, 200)
	update("reopen")
	call(owner, "integrate", f.version, 409)
	checkStatus(t, request(t, s, "POST", discuss, resolve), 200)
	call(owner, "integrate", f.version, 200)
	call(owner, "integrate", f.version, 409)
	saved, err = repo.Work(t.Context(), project.ID, item.ID)
	if err != nil || saved.State != "completed" || saved.Approval.IntegratedBy != ownerID || saved.Approval.IntegratedAt == nil {
		t.Fatal(err, saved.Approval)
	}
	receipt, err := repo.Attempt(t.Context(), project.ID, item.ID, a.ID)
	if err != nil || receipt.ReviewedBy != reviewerID || receipt.ReviewState != "accepted" || len(receipt.Approvals) != 3 || receipt.Approvals[0].IntegratedAt != nil || receipt.Approvals[2].Note == "" {
		t.Fatal(err, receipt)
	}
}

package api

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
)

type textEditRuntime struct {
	*embeddedRuntime
	calls int
}

func (rt *textEditRuntime) BrowseProject(_ context.Context, _ string, in shared.ProjectBrowseRequest) (int, []byte, error) {
	rt.calls++
	rev := in.Query.Review
	if !in.Valid() || in.ReadOnly() || rev == nil || rev.Action != "edit" || rev.Path != "web/source.ts" {
		return 400, nil, nil
	}
	if rev.Version != strings.Repeat("a", 64) {
		return 409, []byte(`{"code":"WORKTREE_REVIEW_CHANGED"}`), nil
	}
	data, err := json.Marshal(shared.RepositoryView{Review: &shared.WorktreeReview{
		Version: fmt.Sprintf("%x", sha256.Sum256([]byte(rev.Message))),
	}})
	return 200, data, err
}

func TestEditRequiresCurrentWorktreeController(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	project := domainProject(t, s, "worktree-edit")
	path := "/v1/projects/" + project.ID
	const owner, reviewer = "maya@example.com", "sam@example.com"
	for _, email := range []string{owner, reviewer} {
		checkStatus(t, request(t, s, "POST", path+"/members", fmt.Sprintf(`{"email":%q,"role":"member","revision":0,"action":"invite"}`, email)), 200)
		checkStatus(t, humanRequest(t, s, email, "POST", path+"/accept-invitation", `{"revision":1}`), 200)
	}
	repo := s.workRepository()
	item, _, err := repo.CreateWork(t.Context(), shared.WorkItem{
		ProjectID: project.ID, WorkspaceID: "ws_edit", ControllerID: "user_maya_example_com",
		ReviewerID: "user_sam_example_com", Kind: "software", FileSpace: "worktree",
	}, "worktree-edit")
	if err != nil {
		t.Fatal(err)
	}
	before := item
	item.State = "awaiting_review"
	item.LatestAttemptID = "attempt_edit"
	item.Approval = &shared.WorktreeApproval{Attempt: item.LatestAttemptID, Version: strings.Repeat("b", 64), Reviewer: item.ReviewerID}
	if err := repo.ReplaceWork(t.Context(), before, item); err != nil {
		t.Fatal(err)
	}
	create := fmt.Sprintf(`{"action":"create","idempotency_key":"edit","work":%q,"brief":{"title":"Fix by hand","example":"Verify result","risk":"local","services":[],"test_services":[],"contracts":[]}}`, item.ID)
	checkStatus(t, humanRequest(t, s, owner, "POST", path+"/features", create), 201)
	feature, err := s.Store.WorkFeature(t.Context(), project.ID, item.ID)
	if err != nil || feature.Stage != "building" {
		t.Fatal(feature, err)
	}
	feature.Stage = "accepted"
	if err := s.Store.SaveFeature(t.Context(), &feature, nil, ""); err != nil {
		t.Fatal(err)
	}
	version := strings.Repeat("a", 64)
	endpoint := path + "/checkouts/" + item.ID + "/repository"
	payload := func(text string) string {
		req := shared.WorktreeReviewRequest{Action: "edit", Path: "web/source.ts", Attempt: item.LatestAttemptID, Version: version, Message: text}
		raw, err := json.Marshal(shared.RepositoryQuery{Review: &req})
		if err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}
	f := &textEditRuntime{embeddedRuntime: rt}
	s.Runtime = f
	body := payload("updated")
	checkStatus(t, humanRequest(t, s, reviewer, "POST", endpoint, body), 403)
	checkStatus(t, request(t, s, "POST", endpoint, body), 403)
	checkStatus(t, humanRequest(t, s, owner, "POST", path+"/checkouts/main/repository", body), 400)
	checkStatus(t, humanRequest(t, s, owner, "POST", endpoint, strings.Replace(body, item.LatestAttemptID, "attempt_old", 1)), 409)
	for _, bad := range []string{
		strings.Replace(body, version, strings.ToUpper(version), 1),
		strings.Replace(body, "web/source.ts", "web/.env", 1),
		strings.Replace(body, `"message":"updated",`, "", 1),
		strings.Replace(body, "updated", "\xff", 1),
		payload(strings.Repeat("é", shared.WorktreeEditLimit/2+1)), payload("a\x00b"),
	} {
		checkStatus(t, humanRequest(t, s, owner, "POST", endpoint, bad), 400)
	}
	for _, state := range []string{"running", "completed", "closed"} {
		other := item
		other.State = state
		if err := repo.ReplaceWork(t.Context(), item, other); err != nil {
			t.Fatal(err)
		}
		checkStatus(t, humanRequest(t, s, owner, "POST", endpoint, body), 409)
		if err := repo.ReplaceWork(t.Context(), other, item); err != nil {
			t.Fatal(err)
		}
	}
	if f.calls != 0 {
		t.Fatal("invalid edit reached a worker")
	}
	stale := humanRequest(t, s, owner, "POST", endpoint, strings.Replace(body, version, strings.Repeat("b", 64), 1))
	checkStatus(t, stale, 409)
	unchanged, err := repo.Work(t.Context(), project.ID, item.ID)
	if err != nil || unchanged.Approval == nil || !strings.Contains(stale.Body.String(), "WORKTREE_REVIEW_CHANGED") {
		t.Fatal(err, unchanged, stale.Body)
	}
	checkStatus(t, humanRequest(t, s, owner, "POST", endpoint, payload(strings.Repeat("<", shared.WorktreeEditLimit))), 200)
	changed, err := s.Store.WorkFeature(t.Context(), project.ID, item.ID)
	if err != nil || changed.Stage != "building" || changed.History[len(changed.History)-1].Action != "edited_file" {
		t.Fatal("editing did not reopen feature testing", changed, err)
	}
	after, err := repo.Work(t.Context(), project.ID, item.ID)
	if err != nil || after.Approval != nil || after.State != item.State || after.LatestAttemptID != item.LatestAttemptID || f.calls != 2 {
		t.Fatal("successful edit should clear only the pending approval", after, err, f.calls)
	}

	// A task-level request after the feature passed must also reopen the
	// feature. The work can then return to review without an agent attempt.
	changed.Stage = "accepted"
	if err := s.Store.SaveFeature(t.Context(), &changed, nil, ""); err != nil {
		t.Fatal(err)
	}
	attempt := shared.WorkAttempt{ID: item.LatestAttemptID, WorkItemID: item.ID, WorkspaceID: item.WorkspaceID, State: "awaiting_review"}
	data, _ := json.Marshal(attempt)
	if _, err := repo.DB.ExecContext(t.Context(), "INSERT INTO work_attempts(id,work_item_id,project_id,workspace_id,delivery_key,metadata) VALUES($1,$2,$3,$4,$5,$6)", attempt.ID, item.ID, project.ID, item.WorkspaceID, "review-edit", string(data)); err != nil {
		t.Fatal(err)
	}
	feedback := fmt.Sprintf(`{"project_id":%q,"expected_attempt_id":%q,"accepted":false,"feedback":"Send the notice once"}`, project.ID, attempt.ID)
	checkStatus(t, humanRequest(t, s, reviewer, "POST", "/v1/work-items/"+item.ID+"/review", feedback), 200)
	reopened, err := s.Store.WorkFeature(t.Context(), project.ID, item.ID)
	if err != nil || reopened.Stage != "building" || reopened.History[len(reopened.History)-1].Action != "task_feedback" {
		t.Fatal("the previous acceptance still appears current", reopened, err)
	}
	checkStatus(t, humanRequest(t, s, reviewer, "POST", endpoint, body), 403)
	checkStatus(t, humanRequest(t, s, owner, "POST", endpoint, strings.Replace(body, version, strings.Repeat("b", 64), 1)), 409)
	checkStatus(t, humanRequest(t, s, owner, "POST", endpoint, strings.Replace(body, version, fmt.Sprintf("%x", sha256.Sum256([]byte("updated"))), 1)), 409)
	returned, err := repo.Work(t.Context(), project.ID, item.ID)
	if err != nil || returned.State != "changes_requested" {
		t.Fatal("a failed edit dismissed the request", returned, err)
	}
	checkStatus(t, humanRequest(t, s, owner, "POST", endpoint, body), 200)
	corrected, err := repo.Work(t.Context(), project.ID, item.ID)
	if err != nil || corrected.State != "awaiting_review" || corrected.Approval != nil || corrected.LatestAttemptID != attempt.ID {
		t.Fatal("manual correction did not return the same work to review", corrected, err)
	}
	previous, err := repo.Attempt(t.Context(), project.ID, item.ID, attempt.ID)
	if err != nil || previous.ReviewFeedback != "Send the notice once" {
		t.Fatal("lost the original feedback", err)
	}
}

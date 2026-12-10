package api

import (
	"context"
	"encoding/json"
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
	if got := request(t, s, "POST", path+"/members", `{"email":"reader@example.com","role":"member","revision":0,"action":"invite"}`); got.Code != 200 {
		t.Fatal(got.Code, got.Body)
	}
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
		if got := request(t, s, "POST", path+"/checkouts/main/repository", body); got.Code != 400 {
			t.Fatal(got.Code, got.Body)
		}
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
	// An eligible reviewer who does not control the thread may verify a clean
	// checkout, but cannot use approval to write to the repository.
	item.State = "awaiting_review"
	item.LatestAttemptID = "attempt_review"
	b, _ = json.Marshal(item)
	if _, err = s.Store.DB.ExecContext(t.Context(), "UPDATE work_items SET metadata=$1 WHERE id=$2", string(b), item.ID); err != nil {
		t.Fatal(err)
	}
	f := &finishReviewRuntime{embeddedRuntime: rt, status: 409}
	s.Runtime = f
	body = `{"review":{"action":"approve","attempt":"attempt_review","version":"` + strings.Repeat("a", 64) + `"}}`
	if got := humanRequest(t, s, member, "POST", endpoint, body); got.Code != 409 || f.lastAction != "complete-clean" {
		t.Fatal(got.Code, got.Body, f.lastAction)
	}

}

// Exercise the same isolated-reader response path used when a worker is stopped.
type finishReviewRuntime struct {
	*embeddedRuntime
	status     int
	calls      int
	lastAction string
}

func (rt *finishReviewRuntime) BrowseProject(_ context.Context, _ string, in shared.ProjectBrowseRequest) (int, []byte, error) {
	rt.calls++
	rt.lastAction = in.Query.Review.Action
	if rt.status != 200 {
		return 409, []byte(`{"code":"WORKTREE_REVIEW_CHANGED"}`), nil
	}
	data, err := json.Marshal(shared.RepositoryView{Review: &shared.WorktreeReview{Version: in.Query.Review.Version}})
	return 200, data, err
}

func TestFinishTaskAfterRepositoryAction(t *testing.T) {
	t.Parallel()
	for action, state := range map[string]string{"discard": "closed", "merge-complete": "completed", "approve": "completed"} {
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
			if err != nil || stored.State != state {
				t.Fatal(stored, err)
			}
		})
	}
}

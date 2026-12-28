package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	assistant "agent-workbench/assistant/protocol"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func TestTodayAccessAndOrder(t *testing.T) {
	s, rt := setup(t)
	checkStatus(t, humanRequest(t, s, "alice@example.com", "GET", "/v1/today", ""), 404)
	token := strings.Repeat("s", 32)
	var calls int
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != assistant.TodayPath || r.Header.Get("Authorization") != "Bearer "+token {
			t.Error("invalid service request")
		}
		var in assistant.Request
		dec := json.NewDecoder(r.Body)
		dec.DisallowUnknownFields()
		if dec.Decode(&in) != nil || len(in.Owner) != 64 {
			t.Error("invalid order request")
		}
		calls++
		for _, id := range in.Eligible {
			if len(id) != 64 {
				t.Error("invalid action id")
			}
		}
		if in.Move != nil {
			w.WriteHeader(409)
			return
		}
		shared.JSON(w, 200, assistant.Order{Revision: 1, IDs: in.Eligible})
	}))
	defer remote.Close()
	client, err := assistant.NewClient(remote.URL, token)
	if err != nil {
		t.Fatal(err)
	}
	s.cfg.Assistant = client
	s.cfg.DashboardLocalOperatorToken = "local-operator"
	s.cfg.ProjectTokens["project-token"] = "default"
	checkStatus(t, domainRequest(t, s, "project-token", "GET", "/v1/today", ""), 404)
	checkStatus(t, request(t, s, "GET", "/v1/today", ""), 404)
	if calls != 0 {
		t.Fatal("non-human access reached assistant")
	}
	const alice = "alice@example.com"
	const bob = "bob@example.com"
	for _, name := range []string{"shop", "research"} {
		project := domainProject(t, s, name)
		addProjectMembers(t, s, project.ID, alice, bob)
		for _, owner := range []string{"user_alice_example_com", "user_bob_example_com", ""} {
			f := store.Feature{ID: "feature_" + owner, ProjectID: project.ID, Stage: "integrated", FeatureBrief: store.FeatureBrief{Title: "Release " + name + " " + owner, Owner: owner}}
			if err := s.Store.SaveFeature(t.Context(), &f, nil, ""); err != nil {
				t.Fatal(err)
			}
		}
		if name == "research" {
			checkStatus(t, humanRequest(t, s, alice, "POST", "/v1/projects/"+project.ID+"/members", `{"email":"bob@example.com","role":"member","revision":2,"action":"revoke"}`), 403)
			checkStatus(t, request(t, s, "POST", "/v1/projects/"+project.ID+"/members", `{"email":"bob@example.com","role":"member","revision":2,"action":"revoke"}`), 200)
		}
	}
	type feed struct {
		Items    []todayAction
		Revision int64
	}
	load := func(w *httptest.ResponseRecorder, want int) feed {
		t.Helper()
		checkStatus(t, w, 200)
		var result feed
		decodeResponse(t, w, &result)
		if len(result.Items) != want || result.Revision != 1 || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal(w.Body)
		}
		return result
	}
	a := load(humanRequest(t, s, alice, "GET", "/v1/today", ""), 2)
	b := load(humanRequest(t, s, bob, "GET", "/v1/today", ""), 1)
	local := load(domainRequest(t, s, "local-operator", "GET", "/v1/today", ""), 2)
	if a.Items[0].ID == a.Items[1].ID || !strings.Contains(a.Items[0].Title, "alice") || b.Items[0].Project != "shop" || !strings.Contains(b.Items[0].Title, "bob") || strings.Contains(local.Items[0].Title, "user_") {
		t.Fatal(a, b, local)
	}
	move := fmt.Sprintf(`{"id":%q,"revision":1,"before":null}`, a.Items[0].ID)
	checkStatus(t, humanRequest(t, s, bob, "POST", "/v1/today/order", move), 409)
	checkStatus(t, humanRequest(t, s, alice, "POST", "/v1/today/order", move), 409)
	checkStatus(t, humanRequest(t, s, alice, "POST", "/v1/today/order", `{"owner":"other"}`), 400)
	if rt.starts != 0 || calls != 4 {
		t.Fatal(rt.starts, calls)
	}
	work := boardWork(t, s)
	work.State = "failed"
	raw, err := json.Marshal(work)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.DB.Exec("UPDATE work_items SET metadata=$1 WHERE id=$2", string(raw), work.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.Store.SaveBoardItem(t.Context(), store.BoardItem{ProjectID: "default", ID: work.ID, Title: "Checkout failure"}, 0); err != nil {
		t.Fatal(err)
	}
	local = load(domainRequest(t, s, "local-operator", "GET", "/v1/today", ""), 3)
	var failure todayAction
	for _, item := range local.Items {
		if item.Work == work.ID {
			failure = item
		}
	}
	if failure.Action != "Investigate failure" || failure.Title != "Checkout failure" || failure.Number != 0 || rt.starts != 0 {
		t.Fatal(failure, rt.starts)
	}
	remote.Close()
	checkStatus(t, humanRequest(t, s, alice, "GET", "/v1/today", ""), 503)
	checkStatus(t, humanRequest(t, s, alice, "GET", "/v1/projects", ""), 200)
}

func TestTodayReviewAndFeatureActions(t *testing.T) {
	task := boardCard{BoardItem: store.BoardItem{ID: "work"}, Work: shared.WorkItem{ID: "work", State: "awaiting_review", LatestAttemptID: "run", ControllerID: "a", ChatAccess: "outputs"}}
	if _, ok := todayTask(task, "b", true, false); ok {
		t.Fatal("open review shown to teammate")
	}
	task.Work.ReviewerID = "b"
	if action, ok := todayTask(task, "b", true, false); !ok || action.Action != "Review changes" {
		t.Fatal(action)
	}
	task.Work.ChatAccess = "owner"
	if _, ok := todayTask(task, "a", true, false); ok {
		t.Fatal("review belongs to b")
	}
	f := store.Feature{ID: "f", Stage: "testing", WorkIDs: []string{"work"}, FeatureBrief: store.FeatureBrief{Owner: "a", Reviewer: "b", Risk: "shared"}, Snapshot: &store.FeatureSnapshot{Attempts: map[string]string{"work": "run"}}}
	tasks := []boardCard{task}
	if got := todayFeature(f, tasks, candidateStatus{}, false, "b"); got != "Test the example" {
		t.Fatal(got)
	}
	f.Snapshot.Attempts["work"] = "old"
	status := new(featureCheckCache).todayStatus(f, tasks)
	if todayFeature(f, tasks, status, false, "a") != "Refresh candidate" || todayFeature(f, tasks, status, false, "b") != "" {
		t.Fatal("stale candidate assigned to tester")
	}
	task.Work.State = "failed"
	if a, ok := todayTask(task, "a", false, false); !ok || a.Action != "Investigate failure" {
		t.Fatal(a)
	}
	task.Work.Archived = true
	if _, ok := todayTask(task, "a", true, false); ok {
		t.Fatal("archived action")
	}
}

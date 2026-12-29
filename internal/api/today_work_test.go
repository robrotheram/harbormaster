package api

import (
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"agent-workbench/internal/dashboard"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func TestTodayWorkPrivacy(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	const path = "/v1/today/work"
	const alice, bob = "alice@example.com", "bob@example.com"
	const owner, next = "user_alice_example_com", "user_bob_example_com"
	project := domainProject(t, s, "personal")
	addProjectMembers(t, s, project.ID, alice, bob)
	s.cfg.ProjectTokens["project-only"] = project.ID
	checkStatus(t, domainRequest(t, s, "project-only", "GET", path, ""), 404)
	checkStatus(t, request(t, s, "GET", path, ""), 404)
	checkStatus(t, humanRequest(t, s, bob, "GET", path+"?owner="+owner, ""), 400)

	create := func(projectID, key string, archived bool) shared.WorkItem {
		t.Helper()
		item, _, err := s.workRepository().CreateWork(t.Context(), shared.WorkItem{
			ProjectID: projectID, WorkspaceID: "ws_private", Kind: "software", ControllerID: owner, ChatOwnerID: owner, Archived: archived,
		}, key)
		if err != nil {
			t.Fatal(err)
		}
		return item
	}
	private := create(project.ID, "private", false)
	create(project.ID, "archived", true)
	create(domainProject(t, s, "inaccessible").ID, "inaccessible", false)
	checkStatus(t, humanRequest(t, s, alice, "POST", "/v1/projects/"+project.ID+"/build-spaces", fmt.Sprintf(`{"id":"space_a","name":"My checkout","work":%q}`, private.ID)), 200)

	if err := s.Store.SetConversationPin(t.Context(), project.ID, owner, "work", private.ID, true); err != nil {
		t.Fatal(err)
	}

	load := func(email string, want int) dashboardItem {
		t.Helper()
		w := humanRequest(t, s, email, "GET", path, "")
		checkStatus(t, w, 200)
		var result struct{ Items []dashboardItem }
		decodeResponse(t, w, &result)
		if len(result.Items) != want || !strings.Contains(w.Header().Get("Cache-Control"), "no-store") || strings.Contains(w.Body.String(), "ws_private") || strings.Contains(w.Body.String(), owner) {
			t.Fatal(w.Body)
		}
		if want == 0 {
			return dashboardItem{}
		}
		return result.Items[0]
	}
	if item := load(alice, 1); item.ID != private.ID || item.SpaceName != "My checkout" || item.Target != "conversation" || item.Chat == nil || !item.Chat.Pinned || item.Chat.HasRequest {
		t.Fatal(item)
	}
	load(bob, 0)
	transfer := fmt.Sprintf(`{"project_id":%q,"expected_controller_id":%q,"controller_id":%q}`, project.ID, owner, next)
	checkStatus(t, humanRequest(t, s, alice, "POST", "/v1/work-items/"+private.ID+"/responsibility", transfer), 200)
	load(alice, 0)
	if item := load(bob, 1); item.ID != private.ID || item.SpaceName != "" || item.SpaceID != "" || item.Chat == nil || item.Chat.Pinned || item.Chat.HasRequest {
		t.Fatal(item)
	}
	if err := s.Store.SaveBoardItem(t.Context(), store.BoardItem{ID: private.ID, ProjectID: project.ID, Title: "Plan checkout", OwnerID: owner}, 0); err != nil {
		t.Fatal(err)
	}
	if item := load(alice, 1); item.Target != "task" || item.Title != "Plan checkout" || item.SpaceName != "" {
		t.Fatal(item)
	}
	if err := s.Store.SaveBoardItem(t.Context(), store.BoardItem{ID: private.ID, ProjectID: project.ID, Title: "Assigned by email", Owner: alice}, 1); err != nil {
		t.Fatal(err)
	}
	if item := load(alice, 1); item.Target != "task" || item.Title != "Assigned by email" {
		t.Fatal(item)
	}
	checkStatus(t, request(t, s, "POST", "/v1/projects/"+project.ID+"/members", `{"email":"alice@example.com","role":"member","revision":2,"action":"revoke"}`), 200)
	load(alice, 0)
	if rt.starts != 0 {
		t.Fatal("reading Today started a worker")
	}
}

func TestTodayWorkTargets(t *testing.T) {
	p := principal{human: shared.HumanIdentity{ID: "user_me"}}
	row := store.TodayWork{Work: shared.WorkItem{Kind: "software", ReviewerID: p.human.ID, ControllerID: "other", LatestAttemptID: "run", State: "awaiting_review", FileSpace: "worktree"}}
	if item, ok := personalItem(p, row); !ok || item.Target != "review" || item.Chat != nil {
		t.Fatal(item)
	}
	row.Work.ControllerID = p.human.ID
	row.Work.SpecificationPath = "work-requests/secret"
	if item, ok := personalItem(p, row); !ok || item.Target != "review" || item.Chat == nil || !item.Chat.HasRequest {
		t.Fatal("a reviewer who also owns the conversation can resume it", item)
	}
	row.Work.ControllerID = "other"
	row.Work.State = "running"
	if _, ok := personalItem(p, row); ok {
		t.Fatal("reviewer received another user's running work")
	}
	row.Work.ControllerID = p.human.ID
	if item, ok := personalItem(p, row); !ok || item.Target != "workspace" {
		t.Fatal(item)
	}
	row.Board.Stage = "archived"
	if _, ok := personalItem(p, row); ok {
		t.Fatal("archived board task")
	}
}

func TestTodayWorkLocalDashboard(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	s.cfg.DashboardLocalOperatorToken = strings.Repeat("o", 32)
	item, _, err := s.workRepository().CreateWork(t.Context(), shared.WorkItem{
		ProjectID: "default", WorkspaceID: "ws_local", Kind: "software", ChatOwnerID: "operator",
	}, "local-thread")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.PostDesignComment(t.Context(), "default", "operator", "private discussion", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.CreateOwnedDesignThread(t.Context(), "default", "alice", store.DesignThread{ID: "thread_private", Title: "Alice's discussion"}); err != nil {
		t.Fatal(err)
	}
	control := httptest.NewServer(s.Handler())
	defer control.Close()
	ingress, err := dashboard.NewLocalInteractiveHandler(control.URL, control.URL, strings.Repeat("r", 32), s.cfg.DashboardLocalOperatorToken)
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	ingress.ServeHTTP(w, httptest.NewRequest("GET", "http://localhost/ui-api/today/work", nil))
	checkStatus(t, w, 200)
	var result struct {
		Items  []dashboardItem
		Design []store.DashboardDesignThread `json:"design_threads"`
	}
	decodeResponse(t, w, &result)
	if len(result.Items) != 1 || result.Items[0].ID != item.ID || result.Items[0].Chat == nil {
		t.Fatal(w.Body)
	}
	if len(result.Design) != 1 || result.Design[0].ID != "" || result.Design[0].ProjectID != "default" || strings.Contains(w.Body.String(), "discussion") {
		t.Fatal(w.Body)
	}
}

func TestTodayPrivateDesignConversations(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	const alice, bob = "alice@example.com", "bob@example.com"
	project := domainProject(t, s, "design-inbox")
	addProjectMembers(t, s, project.ID, alice, bob)
	root := "/v1/projects/" + project.ID
	post := func(email, path, body string) {
		t.Helper()
		checkStatus(t, humanRequest(t, s, email, "POST", root+path, body), 200)
	}
	read := func(email string) []store.DashboardDesignThread {
		t.Helper()
		w := humanRequest(t, s, email, "GET", "/v1/today/work", "")
		checkStatus(t, w, 200)
		var data struct {
			Design []store.DashboardDesignThread `json:"design_threads"`
		}
		decodeResponse(t, w, &data)
		for _, secret := range []string{"personal_main_", "owner_id", "private question", "archived idea", "deleted idea"} {
			if strings.Contains(w.Body.String(), secret) {
				t.Fatal("unexpected private data", w.Body)
			}
		}
		return data.Design
	}
	post(alice, "/design-room/discussion", `{"message":"private question"}`)
	post(alice, "/design-room/threads", `{"id":"branch","title":"My idea","fork_revision":1}`)
	post(alice, "/conversation-preferences", `{"key":"design:branch","pinned":true}`)
	post(alice, "/design-room/threads", `{"id":"old","title":"archived idea"}`)
	post(alice, "/design-room/thread-state", `{"id":"old","state":"archived","revision":3}`)
	post(alice, "/design-room/threads", `{"id":"removed","title":"deleted idea"}`)
	post(alice, "/design-room/thread-state", `{"id":"removed","state":"deleted","revision":5}`)
	post(bob, "/design-room/threads", `{"id":"other","title":"Bob's idea"}`)
	if rows := read(alice); len(rows) != 2 || rows[0].ID != "branch" || !rows[0].Pinned || rows[0].Title != "My idea" || rows[0].ProjectID != project.ID || rows[1].ID != "" || rows[1].Title != "Main conversation" {
		t.Fatal(rows)
	}
	if rows := read(bob); len(rows) != 1 || rows[0].ID != "other" || rows[0].Pinned {
		t.Fatal(rows)
	}
	checkStatus(t, request(t, s, "POST", root+"/members", `{"email":"alice@example.com","role":"member","revision":2,"action":"revoke"}`), 200)
	if rows := read(alice); len(rows) != 0 || rt.starts != 0 {
		t.Fatal(rows, rt.starts)
	}
}

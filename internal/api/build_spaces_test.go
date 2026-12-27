package api

import (
	"fmt"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func TestPersonalBuildSpaces(t *testing.T) {
	t.Parallel()
	s, runtime := setup(t)
	ctx := t.Context()
	project := domainProject(t, s, "build-spaces")
	other := domainProject(t, s, "another-build-project")
	path := "/v1/projects/" + project.ID + "/build-spaces"
	const alice, bob = "alice@example.com", "bob@example.com"
	const controller = "user_alice_example_com"
	for _, member := range []store.ProjectMember{
		{ProjectID: project.ID, UserID: controller, Email: alice, Role: "member", Status: "active"},
		{ProjectID: project.ID, UserID: "user_bob_example_com", Email: bob, Role: "admin", Status: "active"},
	} {
		if err := s.Store.SaveMember(ctx, member, 0, "", true); err != nil {
			t.Fatal(err)
		}
	}
	create := func(projectID, kind, key string) string {
		t.Helper()
		item, _, err := s.workRepository().CreateWork(ctx, shared.WorkItem{
			ProjectID: projectID, WorkspaceID: "ws_agent", Kind: kind, ControllerID: controller, ChatOwnerID: controller,
		}, key)
		if err != nil {
			t.Fatal(err)
		}
		return item.ID
	}
	first := create(project.ID, shared.WorkKindDesktop, "orders")
	second := create(project.ID, shared.WorkKindDataScience, "inventory")
	research := create(project.ID, "research", "research")
	digest := create(project.ID, "digest", "digest")
	foreign := create(other.ID, "software", "other-project")
	id := "b1bc74d4-a190-4c43-938c-43fd0465440c"
	post := func(email, body string, status int) store.BuildSpace {
		t.Helper()
		w := humanRequest(t, s, email, "POST", path, body)
		checkStatus(t, w, status)
		var space store.BuildSpace
		if status == 200 {
			decodeResponse(t, w, &space)
			if !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
				t.Fatal("private workspace update was cacheable")
			}
		}
		return space
	}
	list := func(w *httptest.ResponseRecorder, want ...store.BuildSpace) {
		t.Helper()
		checkStatus(t, w, 200)
		var result struct {
			Items []store.BuildSpace `json:"items"`
		}
		decodeResponse(t, w, &result)
		if !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
			t.Fatal("private workspace index was cacheable")
		}
		if !reflect.DeepEqual(result.Items, append([]store.BuildSpace{}, want...)) {
			t.Fatalf("got workspace index %+v, want %+v", result.Items, want)
		}
	}
	s.cfg.ProjectTokens = map[string]string{"build-client": project.ID}
	for _, method := range []string{"GET", "POST"} {
		checkStatus(t, domainRequest(t, s, "build-client", method, path, ""), 404)
		checkStatus(t, humanRequest(t, s, "outsider@example.com", method, path, ""), 404)
	}
	attach := func(work string) string {
		return fmt.Sprintf(`{"id":%q,"name":"  Guest checkout  ","work":%q}`, id, work)
	}
	for _, body := range []string{
		`{}`, `{"id":"../x","name":"Name"}`, `{"id":"space","work":"not_a_thread"}`,
		`{"id":"space","name":"  "}`, `{"id":"space","name":"Line\nbreak"}`,
		`{"id":"space","name":"Name","user_id":"bob"}`,
		fmt.Sprintf(`{"id":%q,"name":%q}`, id, strings.Repeat("界", 101)),
	} {
		post(alice, body, 400)
	}
	post(alice, fmt.Sprintf(`{"id":%q,"work":%q}`, id, first), 404)
	post(alice, fmt.Sprintf(`{"id":%q,"name":"Missing"}`, id), 404)
	post(alice, attach(research), 404)
	post(alice, attach(digest), 404)
	post(alice, attach(foreign), 404)
	list(humanRequest(t, s, alice, "GET", path, ""))
	space := post(alice, attach(first), 200)
	if !reflect.DeepEqual(space, store.BuildSpace{ID: id, Name: "Guest checkout", WorkIDs: []string{first}}) {
		t.Fatal("unexpected create", space)
	}
	post(bob, attach(first), 404)
	post(bob, fmt.Sprintf(`{"id":%q,"name":"Rename"}`, id), 404)
	list(humanRequest(t, s, bob, "GET", path+"?audit=1", ""))
	list(request(t, s, "GET", path, ""))
	checkStatus(t, request(t, s, "POST", path, attach(first)), 404)
	competing := fmt.Sprintf(`{"id":"another","name":"Duplicate","work":%q}`, first)
	post(alice, competing, 409)
	name := strings.Repeat("界", 100)
	post(alice, fmt.Sprintf(`{"id":%q,"name":%q}`, id, name), 200)
	post(alice, attach(first), 200)
	space = post(alice, fmt.Sprintf(`{"id":%q,"work":%q}`, id, second), 200)
	if space.Name != name || len(space.WorkIDs) != 2 {
		t.Fatal("attach lost previous work or rename", space)
	}
	s = New(s.Store, runtime, s.cfg)
	list(humanRequest(t, s, alice, "GET", path, ""), space)
	if published, err := s.Store.HasBoardItem(ctx, project.ID, first); err != nil || published {
		t.Fatal("workspace creation published a private draft", err)
	}
	transfer := fmt.Sprintf(`{"project_id":%q,"expected_controller_id":%q,"controller_id":"user_bob_example_com"}`, project.ID, controller)
	checkStatus(t, humanRequest(t, s, alice, "POST", "/v1/work-items/"+first+"/responsibility", transfer), 200)
	space.WorkIDs = []string{second}
	list(humanRequest(t, s, alice, "GET", path, ""), space)
	post(alice, attach(first), 404)
	post(alice, competing, 404)
	list(humanRequest(t, s, bob, "GET", path, ""))
	// Reusing a client UUID in a different account cannot expose a name
	// or attach the user's thread to the previous controller's group.
	fresh := post(bob, attach(first), 200)
	if fresh.Name != "Guest checkout" || len(fresh.WorkIDs) != 1 || fresh.WorkIDs[0] != first {
		t.Fatal("shared a private workspace after handoff", fresh)
	}
	list(humanRequest(t, s, alice, "GET", path, ""), space)
	if runtime.starts != 0 {
		t.Fatal("a metadata update started a worker")
	}
}

func TestBuildSpacesDashboardIngress(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	item, _, err := s.workRepository().CreateWork(t.Context(), shared.WorkItem{
		ProjectID: "default", WorkspaceID: "ws_local", Kind: "software", ChatOwnerID: "operator",
	}, "local-build")
	if err != nil {
		t.Fatal(err)
	}
	ingress := dashboardIngress(t, s)
	for _, method := range []string{"POST", "GET"} {
		body := ""
		if method == "POST" {
			body = fmt.Sprintf(`{"id":"local","name":"One-click build","work":%q}`, item.ID)
		}
		r := httptest.NewRequest(method, "http://localhost/ui-api/projects/default/build-spaces", strings.NewReader(body))
		r.Header.Set("Origin", "http://localhost")
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Workbench-Request", "1")
		w := httptest.NewRecorder()
		ingress.ServeHTTP(w, r)
		checkStatus(t, w, 200)
		if !strings.Contains(w.Body.String(), item.ID) || !strings.Contains(w.Body.String(), "One-click build") {
			t.Fatalf("missing personal workspace through dashboard %s: %s", method, w.Body)
		}
	}
}

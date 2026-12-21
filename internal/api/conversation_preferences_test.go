package api

import (
	"fmt"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func TestConversationPreferences(t *testing.T) {
	t.Parallel()
	s, runtime := setup(t)
	project := domainProject(t, s, "conversations")
	other := domainProject(t, s, "other-conversations")
	root := "/v1/projects/" + project.ID
	path := root + "/conversation-preferences"
	otherPath := "/v1/projects/" + other.ID + "/conversation-preferences"
	const alice, bob = "alice@example.com", "bob@example.com"
	for _, email := range []string{alice, bob} {
		invite := fmt.Sprintf(`{"email":%q,"role":"member","revision":0,"action":"invite"}`, email)
		checkStatus(t, request(t, s, "POST", root+"/members", invite), 200)
		checkStatus(t, humanRequest(t, s, email, "POST", root+"/accept-invitation", `{"revision":1}`), 200)
	}
	pins := func(w *httptest.ResponseRecorder, want ...string) {
		t.Helper()
		checkStatus(t, w, 200)
		if !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
			t.Fatal("personal preferences were cacheable")
		}
		var data struct {
			Pins []string `json:"pins"`
		}
		decodeResponse(t, w, &data)
		if data.Pins == nil || !slices.Equal(data.Pins, want) {
			t.Fatalf("got pins %v, want %v", data.Pins, want)
		}
	}
	const main = `{"key":"design:","pinned":true}`
	pins(humanRequest(t, s, alice, "GET", path, ""))
	pins(humanRequest(t, s, alice, "POST", path, main), "design:")
	pins(humanRequest(t, s, alice, "POST", path, main), "design:")
	for _, input := range []string{
		`{"key":"design:"}`, `{"key":"design:","pinned":null}`,
		`{"key":"work:","pinned":true}`, `{"key":"work:thread_1","pinned":true}`,
		`{"key":"design:../foo","pinned":true}`, `{"key":"design","pinned":true}`,
		`{"key":"design:personal_main_abc","pinned":true}`,
		`{"key":"unknown:a","pinned":true}`, `{"key":"design:","user_id":"other","pinned":false}`,
	} {
		checkStatus(t, humanRequest(t, s, alice, "POST", path, input), 400)
	}
	work, _, err := s.workRepository().CreateWork(t.Context(), shared.WorkItem{
		ProjectID: project.ID, WorkspaceID: "ws_agent", Kind: "software", ControllerID: "user_alice_example_com",
	}, "task-1")
	if err != nil {
		t.Fatal(err)
	}
	workKey := "work:" + work.ID
	pinWork := fmt.Sprintf(`{"key":%q,"pinned":true}`, workKey)
	pins(humanRequest(t, s, alice, "POST", path, pinWork), "design:", workKey)
	if _, err := s.Store.CreateOwnedDesignThread(t.Context(), project.ID, "user_alice_example_com", store.DesignThread{ID: "branch", Title: "Private conversation"}); err != nil {
		t.Fatal(err)
	}
	const named = `{"key":"design:branch","pinned":true}`
	pins(humanRequest(t, s, alice, "POST", path, named), "design:", "design:branch", workKey)
	pins(humanRequest(t, s, bob, "GET", path, ""))
	checkStatus(t, humanRequest(t, s, bob, "POST", path, named), 404)
	checkStatus(t, humanRequest(t, s, bob, "POST", path, pinWork), 404)
	checkStatus(t, request(t, s, "POST", path, named), 404)
	checkStatus(t, request(t, s, "POST", path, pinWork), 404)
	pins(humanRequest(t, s, bob, "POST", path, main), "design:")
	pins(request(t, s, "GET", path, ""))
	checkStatus(t, request(t, s, "POST", otherPath, pinWork), 404)
	checkStatus(t, request(t, s, "POST", otherPath, named), 404)
	pins(request(t, s, "GET", otherPath, ""))
	s.cfg.ProjectTokens = map[string]string{"project-credential": project.ID}
	for _, method := range []string{"GET", "POST"} {
		checkStatus(t, humanRequest(t, s, "other@example.com", method, path, ""), 404)
		checkStatus(t, domainRequest(t, s, "project-credential", method, path, ""), 404)
	}
	s = New(s.Store, runtime, s.cfg)
	pins(humanRequest(t, s, alice, "GET", path, ""), "design:", "design:branch", workKey)
	for range 2 {
		pins(humanRequest(t, s, alice, "POST", path, `{"key":"design:branch","pinned":false}`), "design:", workKey)
	}
	pins(humanRequest(t, s, bob, "GET", path, ""), "design:")
	checkStatus(t, request(t, s, "POST", root+"/members", `{"email":"bob@example.com","role":"member","revision":2,"action":"revoke"}`), 200)
	checkStatus(t, humanRequest(t, s, bob, "GET", path, ""), 404)
	if runtime.starts != 0 {
		t.Fatal("pinning started a worker")
	}
}

func TestConversationPagingThroughDashboard(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	p := domainProject(t, s, "many-threads")
	other := domainProject(t, s, "unrelated")
	ingress := dashboardIngress(t, s)
	call := func(method, path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "http://localhost/ui-api"+path, strings.NewReader(body))
		r.Header.Set("Origin", "http://localhost")
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Workbench-Request", "1")
		w := httptest.NewRecorder()
		ingress.ServeHTTP(w, r)
		return w
	}
	repo := s.workRepository()
	var ids []string
	for i := range 202 {
		project := p.ID
		if i == 201 {
			project = other.ID
		}
		item, _, err := repo.CreateWork(t.Context(), shared.WorkItem{
			ProjectID: project, WorkspaceID: "ws_1", Kind: "software", AutomaticWorker: true,
		}, fmt.Sprintf("item-%d", i))
		if err != nil {
			t.Fatal(err)
		}
		if project == p.ID {
			ids = append(ids, item.ID)
		}
	}
	slices.Sort(ids)
	path := "/work-items?project_id=" + p.ID
	page := func(url string, want []string, cursor string) {
		t.Helper()
		w := call("GET", url, "")
		checkStatus(t, w, 200)
		var result struct {
			Items []shared.WorkItem `json:"items"`
			Next  string            `json:"next"`
		}
		decodeResponse(t, w, &result)
		if len(result.Items) != len(want) || result.Next != cursor {
			t.Fatalf("got %d items and cursor %q", len(result.Items), result.Next)
		}
		for i, item := range result.Items {
			if item.ProjectID != p.ID || item.ID != want[i] {
				t.Fatal("out of scope item or incorrect order", item.ID)
			}
		}
	}
	page(path, ids[:200], ids[199])
	page(path+"&after="+ids[199], ids[200:], "")
	page(path+"&after="+ids[200], nil, "")
	board := "/board?project_id=" + p.ID
	page(board, ids[:200], ids[199])
	page(board+"&after="+ids[199], ids[200:], "")
	for _, cursor := range []string{"../x", "thread_1", "work_1&after=work_2"} {
		checkStatus(t, call("GET", path+"&after="+cursor, ""), 400)
	}
	key := "work:" + ids[200]
	preferences := "/projects/" + p.ID + "/conversation-preferences"
	for _, w := range []*httptest.ResponseRecorder{
		call("POST", preferences, fmt.Sprintf(`{"key":%q,"pinned":true}`, key)),
		call("GET", preferences, ""),
	} {
		checkStatus(t, w, 200)
		if !strings.Contains(w.Body.String(), key) {
			t.Fatal(w.Body)
		}
	}
}

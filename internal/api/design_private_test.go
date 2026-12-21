package api

import (
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"agent-workbench/internal/store"
)

func TestPrivateDesignThreads(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	p := domainProject(t, s, "private-design")
	root := "/v1/projects/" + p.ID
	room := root + "/design-room"
	const alice, bob, admin = "alice@example.com", "bob@example.com", "admin@example.com"
	const owner = "user_alice_example_com"
	for _, email := range []string{alice, bob, admin} {
		role := "member"
		if email == admin {
			role = "admin"
		}
		checkStatus(t, request(t, s, "POST", root+"/members", fmt.Sprintf(`{"email":%q,"role":%q,"revision":0,"action":"invite"}`, email, role)), 200)
		checkStatus(t, humanRequest(t, s, email, "POST", root+"/accept-invitation", `{"revision":1}`), 200)
	}
	read := func(email, suffix string, status int) string {
		t.Helper()
		w := humanRequest(t, s, email, "GET", room+suffix, "")
		checkStatus(t, w, status)
		return w.Body.String()
	}
	post := func(email, suffix, body string, status int) {
		t.Helper()
		w := humanRequest(t, s, email, "POST", room+suffix, body)
		checkStatus(t, w, status)
	}
	read("outside@example.com", "/threads", 404)
	s.cfg.ProjectTokens = map[string]string{"agent": p.ID}
	checkStatus(t, domainRequest(t, s, "agent", "GET", room+"/threads", ""), 404)
	checkStatus(t, domainRequest(t, s, "agent", "GET", room+"?audit=1", ""), 404)
	ingress := dashboardIngress(t, s)
	dashboard := func(path string) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		ingress.ServeHTTP(w, httptest.NewRequest("GET", "http://localhost/ui-api"+strings.TrimPrefix(room, "/v1")+path, nil))
		checkStatus(t, w, 200)
		return w
	}
	var fresh store.DesignThreadIndex
	decodeResponse(t, dashboard("/threads"), &fresh)
	if len(fresh.Items) != 1 || fresh.Items[0].ID != "" || fresh.Items[0].Title != "Main conversation" {
		t.Fatal(fresh)
	}
	var count int
	if err := s.Store.DB.QueryRowContext(t.Context(), "SELECT COUNT(*) FROM design_rooms WHERE project_id=$1", p.ID).Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
	post(alice, "/discussion", `{"message":"private main content"}`, 200)
	post(alice, "/threads", `{"id":"branch","title":"private branch","fork_revision":1}`, 200)
	post(alice, "/discussion", `{"message":"private reply","thread_id":"branch"}`, 200)
	post(alice, "/save-proposal", `{"id":"suggest_one","version":0,"title":"Plan","description":"private proposal"}`, 200)
	post(alice, "/ticket-comment", `{"id":"suggest_one","comment_id":"note","text":"private comment"}`, 200)
	post(alice, "/report", `{"base_revision":0,"markdown":"Published output"}`, 200)
	if got := read(alice, "?thread=branch", 200); !strings.Contains(got, "private main content") || !strings.Contains(got, "private reply") {
		t.Fatal(got)
	}
	if got := read(alice, "/threads", 200); !strings.Contains(got, "private branch") || strings.Contains(got, "private reply") || strings.Contains(got, "personal_main_") {
		t.Fatal(got)
	}
	if got := read(alice, "/tickets", 200); !strings.Contains(got, "private comment") {
		t.Fatal(got)
	}
	for _, email := range []string{bob, admin} {
		for _, suffix := range []string{"", "/threads", "/discussion?before=100", "/tickets"} {
			if got := read(email, suffix, 200); strings.Contains(got, "private") || strings.Contains(got, owner) || strings.Contains(got, `"main_has_content":true`) {
				t.Fatal("personal discussion leaked", suffix, got)
			}
		}
		if got := read(email, "", 200); !strings.Contains(got, "Published output") {
			t.Fatal(got)
		}
		read(email, "?thread=branch", 404)
		read(email, "/discussion?thread=branch&before=100", 404)
		post(email, "/discussion", `{"message":"join","thread_id":"branch"}`, 404)
		post(email, "/rename-thread", `{"id":"branch","previous_title":"private branch","title":"stolen"}`, 404)
		post(email, "/threads", `{"id":"other","title":"fork","parent_id":"branch","fork_revision":3}`, 409)
		post(email, "/threads", `{"id":"other","title":"fork","fork_revision":1}`, 409)
		post(email, "/thread-state", `{"id":"branch","state":"deleted","revision":6}`, 409)
		post(email, "/ask", `{"revision":6,"thread_id":"branch","question":"Explain"}`, 404)
		post(email, "/approve", `{"revision":6,"thread_id":"branch"}`, 404)
		post(email, "/draft-document", `{"revision":6,"thread_id":"branch"}`, 404)
		post(email, "/create-ticket", `{"id":"suggest_one","version":1}`, 409)
		post(email, "/save-proposal", `{"id":"suggest_one","version":1,"title":"Other","description":"Changed"}`, 409)
		post(email, "/ticket-comment", `{"id":"suggest_one","comment_id":"other","text":"Changed"}`, 409)
	}
	for _, suffix := range []string{"/threads?audit=1", "?thread=branch&audit=1", "/discussion?thread=branch&audit=1&before=100"} {
		read(bob, suffix, 403)
		if got := read(admin, suffix, 200); !strings.Contains(got, "private") {
			t.Fatal("missing audited thread", suffix, got)
		}
		if got := dashboard(suffix).Body.String(); !strings.Contains(got, "private") {
			t.Fatal("operator ingress", suffix, got)
		}
	}
	if got := dashboard("").Body.String(); strings.Contains(got, "private") {
		t.Fatal(got)
	}
	var index store.DesignThreadIndex
	decodeResponse(t, dashboard("/threads?audit=1"), &index)
	var main string
	for _, item := range index.Items {
		if item.Title == "Main conversation" && item.Owner == owner {
			main = item.ID
		}
	}
	if main == "" {
		t.Fatal("no auditable main", index)
	}
	read(bob, "?thread="+main, 404)
	post(admin, "/discussion?audit=1", `{"message":"join","thread_id":"branch"}`, 400)
	post(admin, "/threads?audit=1", `{"id":"edit","title":"Attempted edit"}`, 400)
	if got := read(admin, "?audit=1&thread="+main, 200); !strings.Contains(got, "private main content") {
		t.Fatal(got)
	}
	post(alice, "/thread-state", `{"id":"","state":"archived","revision":6}`, 200)
	if got := read(alice, "/discussion?before=50", 200); strings.Contains(got, "private main content") {
		t.Fatal(got)
	}
	if got := read(alice, "?thread=branch", 200); !strings.Contains(got, "private main content") {
		t.Fatal("fork lost inherited context", got)
	}
	post(alice, "/create-ticket", `{"id":"suggest_one","version":1}`, 200)
	for _, email := range []string{alice, bob, admin} {
		w := humanRequest(t, s, email, "GET", "/v1/board?project_id="+p.ID, "")
		checkStatus(t, w, 200)
		var board struct {
			Items []boardCard `json:"items"`
		}
		decodeResponse(t, w, &board)
		if len(board.Items) != 1 || board.Items[0].Title != "Plan" || strings.Contains(w.Body.String(), "private comment") {
			t.Fatal("expected only the published task", w.Body)
		}
		item := board.Items[0]
		if (item.DesignTicketID != "") != (email == alice) || (item.DesignThreadID != "") != (email == alice) {
			t.Fatal("private source link must only appear to the owner", email, w.Body)
		}
	}
	if rt.starts != 0 {
		t.Fatal("unauthorized request started a worker", rt.starts)
	}
}

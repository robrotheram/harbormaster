package api

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func TestDesignTicketsReviewedBeforeCreatingProjectWork(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	const path = "/v1/projects/default/design-room"
	title := "Resume a worker"
	description := "Restore the last checkpoint. Verify a completed step runs only once."
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if !strings.Contains(string(body), "Keep checkpoints") || !strings.Contains(string(body), "dependency order") {
			t.Error("worker request lost project plan or ticket instructions")
		}
		reply, _ := json.Marshal(shared.DesignReply{Brief: "Keep checkpoints", Proposal: "### " + title + "\n" + description + "\n\n### Test interrupted writes\nRestart during a write and verify the previous checkpoint."})
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, string(reply))
	}))
	defer upstream.Close()
	rt.upstream = upstream.URL
	ws := create(t, s, "ticket-worker")
	if _, err := rt.StartConfigured(t.Context(), ws.ID, protocol.WorkspaceSpec{}); err != nil {
		t.Fatal(err)
	}
	post := func(action, body string, status int) string {
		t.Helper()
		w := request(t, s, "POST", path+action, body)
		if w.Code != status {
			t.Fatalf("%s: %d %s", action, w.Code, w.Body)
		}
		return w.Body.String()
	}
	generate := func(rev int) string {
		return fmt.Sprintf(`{"revision":%d,"board_format":"mermaid","workspace_id":%q}`, rev, ws.ID)
	}
	post("/suggest-tickets", generate(0), 400)
	post("/report", `{"base_revision":0,"markdown":"Keep checkpoints"}`, 200)
	post("/suggest-tickets", generate(1), 200)
	post("/suggest-tickets", generate(1), 409)
	read := func() []store.DesignTicket {
		t.Helper()
		w := request(t, s, "GET", path, "")
		var room struct {
			store.DesignRoom
			Tickets []store.DesignTicket `json:"tickets"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &room); err != nil || room.Report != "Keep checkpoints" || len(room.Turns) == 0 || room.Turns[0].Question != "Suggest tasks" || len(room.Turns[0].SuggestedTasks) != 2 || !strings.Contains(room.Turns[0].Reply, title) {
			t.Fatal("suggestions changed the design", w.Body.String())
		}
		return room.Tickets
	}
	drafts := read()
	if len(drafts) != 2 || drafts[0].Title != title || drafts[0].Description != description || drafts[0].WorkID != "" {
		t.Fatal(drafts)
	}
	if w := request(t, s, "GET", "/v1/board?project_id=default", ""); strings.Contains(w.Body.String(), title) {
		t.Fatal("suggesting dispatched work", w.Body.String())
	}
	promote := fmt.Sprintf(`{"id":%q}`, drafts[0].ID)
	if w := humanRequest(t, s, "outsider@example.com", "POST", path+"/create-ticket", promote); w.Code != 404 {
		t.Fatal("foreign member promoted ticket", w.Code)
	}
	first := post("/create-ticket", promote, 200)
	if second := post("/create-ticket", promote, 200); second != first {
		t.Fatal("duplicate ticket", first, second)
	}
	post("/suggest-tickets", generate(3), 200)
	post("/create-ticket", `{"id":"suggest_missing"}`, 409)
	updated := read()
	discussion, err := s.Store.DesignDiscussion(t.Context(), "default", 10)
	if err != nil || len(discussion) != 2 || discussion[0].SuggestedTasks[0] != drafts[0].ID || len(discussion[1].SuggestedTasks) != 0 || discussion[1].Reply != "No additional tasks suggested." {
		t.Fatal(discussion, err)
	}
	if len(updated) != 2 || updated[0].ID != drafts[0].ID || updated[0].WorkID == "" || updated[1].ID != drafts[1].ID {
		t.Fatal("additional suggestions altered the reviewed set", updated)
	}
	var board struct {
		Items []boardCard `json:"items"`
	}
	w := request(t, s, "GET", "/v1/board?project_id=default", "")
	if err := json.Unmarshal(w.Body.Bytes(), &board); err != nil || len(board.Items) != 1 {
		t.Fatal(w.Body.String())
	}
	item := board.Items[0]
	if item.DesignTicketID != drafts[0].ID || item.ID != updated[0].WorkID || item.Work.State != "planned" || item.Title != title || item.Description == nil || *item.Description != description || item.Work.WorkspaceID != "" {
		t.Fatal(item)
	}
}

func TestDesignTicketProposalValidation(t *testing.T) {
	t.Parallel()
	for _, input := range []string{"", "Here are your tickets", "### ", "### Title", "### Same\nOne\n### SAME\nTwo", "### Too large " + strings.Repeat("x", 256) + "\nBody", strings.Repeat("### Task\nBody\n", 7), "### A\nBad\x00body"} {
		if _, ok := parseDesignTickets(input); ok {
			t.Errorf("accepted invalid proposal %q", input)
		}
	}
	if items, ok := parseDesignTickets("No additional tickets."); !ok || len(items) != 0 {
		t.Fatal(items, ok)
	}
}

func TestTeamProposalReview(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	const base = "/v1/projects/default/design-room"
	readTickets := func() []store.DesignTicket {
		t.Helper()
		w := request(t, s, "GET", base+"/tickets", "")
		var list struct{ Items []store.DesignTicket }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &list) != nil || list.Items == nil {
			t.Fatalf("read suggestions: %d %s", w.Code, w.Body)
		}
		return list.Items
	}
	if got := readTickets(); len(got) != 0 {
		t.Fatal(got)
	}
	if w := humanRequest(t, s, "outsider@example.com", "GET", base+"/tickets", ""); w.Code != 404 {
		t.Fatal("read another project's suggestions", w.Code)
	}
	post := func(path, body string, code int) {
		t.Helper()
		w := request(t, s, "POST", base+path, body)
		if w.Code != code {
			t.Fatal(path, w.Code, w.Body.String())
		}
	}
	const proposal = `{"id":"suggest_first","version":0,"title":"Restore from backup","description":"Check restore time","section":"Recovery"}`
	post("/save-proposal", proposal, 200)
	post("/save-proposal", proposal, 200)
	post("/save-proposal", `{"id":"suggest_first","version":1,"title":"Verify restore time","description":"Time an isolated restore","section":"Recovery"}`, 200)
	post("/save-proposal", `{"id":"suggest_first","version":1,"title":"Stale edit","description":"Do not overwrite"}`, 409)
	const comment = `{"id":"suggest_first","comment_id":"comment_one","text":"Use a known checkpoint."}`
	if w := humanRequest(t, s, "outsider@example.com", "POST", base+"/ticket-comment", comment); w.Code != 404 {
		t.Fatal(w.Code)
	}
	post("/ticket-comment", comment, 200)
	post("/ticket-comment", comment, 200)
	if got := readTickets(); len(got) != 1 || got[0].WorkID != "" || got[0].Version != 2 {
		t.Fatal(got)
	}
	post("/create-ticket", `{"id":"suggest_first","version":1}`, 409)
	post("/create-ticket", `{"id":"suggest_first","version":2}`, 200)
	post("/save-proposal", `{"id":"suggest_first","version":2,"title":"Late edit","description":"After creation"}`, 409)
	tickets := readTickets()
	if len(tickets) != 1 {
		t.Fatal(tickets)
	}
	ticket := tickets[0]
	if ticket.Author == "" || ticket.Section != "Recovery" || ticket.Title != "Verify restore time" || ticket.WorkID == "" || ticket.Version != 2 || len(ticket.Comments) != 1 || ticket.Comments[0].Author == "" {
		t.Fatal(ticket)
	}
	history, err := s.Store.DesignDiscussion(t.Context(), "default", 100)
	if err != nil || len(history) != 1 || history[0].ReplyToTask == nil || history[0].ReplyToTask.ID != ticket.ID || history[0].Question != "Use a known checkpoint." {
		t.Fatal(history, err)
	}
	post("/ticket-comment", `{"id":"suggest_missing","comment_id":"comment_two","text":"missing"}`, 409)
}

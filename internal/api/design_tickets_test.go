package api

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"agent-workbench/internal/store"
)

func TestDesignTicketsReviewedBeforeCreatingProjectWork(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	const path = "/v1/projects/default/design-room"
	title := "Resume a worker"
	description := "Restore the last checkpoint. Verify a completed step runs only once."
	post := func(action, body string, status int) string {
		t.Helper()
		w := request(t, s, "POST", path+action, body)
		checkStatus(t, w, status)
		return w.Body.String()
	}
	post("/suggest-tickets", "{}", 404)
	post("/report", `{"base_revision":0,"markdown":"Keep checkpoints"}`, 200)
	post("/save-proposal", fmt.Sprintf(`{"id":"suggest_resume","version":0,"title":%q,"description":%q}`, title, description), 200)
	read := func() []store.DesignTicket {
		t.Helper()
		w := request(t, s, "GET", path, "")
		var room struct {
			store.DesignRoom
			Tickets []store.DesignTicket `json:"tickets"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &room); err != nil || room.Report != "Keep checkpoints" {
			t.Fatal("suggestions changed the design", w.Body.String())
		}
		return room.Tickets
	}
	drafts := read()
	if len(drafts) != 1 || drafts[0].Title != title || drafts[0].Description != description || drafts[0].WorkID != "" {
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
	post("/create-ticket", `{"id":"suggest_missing"}`, 409)
	updated := read()
	if len(updated) != 1 || updated[0].ID != drafts[0].ID || updated[0].WorkID == "" {
		t.Fatal(updated)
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
		checkStatus(t, w, code)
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

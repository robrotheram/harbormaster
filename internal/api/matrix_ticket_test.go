package api

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"agent-workbench/assistant/protocol"
	"agent-workbench/internal/store"
)

func TestMatrixTicketConfirmation(t *testing.T) {
	s, rt := setup(t)
	s.cfg.Assistant = &protocol.Client{}
	s.cfg.MatrixToken = strings.Repeat("m", 32)
	now := time.Now()
	s.now = func() time.Time { return now }
	const bot = "@bot:example.org"
	const room = "!chat:example.org"
	const alice = "alice@example.com"
	project := domainProject(t, s, "BookNook")
	other := domainProject(t, s, "Hidden")
	addProjectMembers(t, s, project.ID, alice)
	link := store.MatrixLink{Owner: "user_alice_example_com", Human: "user_alice_example_com", Email: alice, Bot: bot, Sender: "@alice:example.org", Binding: "connection"}
	if ok, err := s.Store.SaveMatrixSettings(t.Context(), store.MatrixConfig{}, store.MatrixConfig{Bot: bot}); err != nil || !ok {
		t.Fatal(err)
	}
	if ok, err := s.Store.ApproveMatrixChat(t.Context(), link, room, 1); err != nil || !ok {
		t.Fatal(err)
	}
	ask := func(q protocol.MatrixRequest, want int) protocol.MatrixTicket {
		t.Helper()
		payload, _ := json.Marshal(q)
		res := domainRequest(t, s, s.cfg.MatrixToken, "POST", protocol.MatrixPath, string(payload))
		checkStatus(t, res, want)
		if want != 200 {
			return protocol.MatrixTicket{}
		}
		var result protocol.MatrixResponse
		decodeResponse(t, res, &result)
		if result.Binding != link.Binding || result.Ticket == nil {
			t.Fatalf("unexpected response %+v", result)
		}
		return *result.Ticket
	}
	draft := protocol.MatrixRequest{Command: "draft", Revision: 1, Bot: bot, Room: room, Sender: link.Sender, Event: "$draft", Title: "Prepare a data science report on a squirrel dataset"}
	receipt := protocol.MatrixRequest{Command: "preview_sent", Revision: 1, Bot: bot, Room: room, Sender: link.Sender, Event: "$draft", ReplyTo: "$preview", Binding: link.Binding}
	confirm := protocol.MatrixRequest{Command: "confirm", Revision: 1, Bot: bot, Room: room, Sender: link.Sender, Event: "$yes", ReplyTo: "$preview"}
	ticket := ask(draft, 200)
	if ticket.Project != project.Name || ticket.Status != "draft" || ticket.Kind != "data-science" || ticket.Description == "" {
		t.Fatal(ticket)
	}
	if ask(confirm, 200).Status != "missing" {
		t.Fatal("accepted before preview")
	}
	ask(receipt, 200)
	otherRoom := confirm
	otherRoom.Room = "!other:example.org"
	ask(otherRoom, 404)
	otherSender := confirm
	otherSender.Sender = "@bob:example.org"
	ask(otherSender, 404)
	stale := confirm
	stale.ReplyTo = "$old"
	if ask(stale, 200).Status != "missing" {
		t.Fatal("accepted another preview")
	}
	cancel := confirm
	cancel.Command = "cancel"
	if ask(cancel, 200).Status != "cancelled" || ask(confirm, 200).Status != "missing" {
		t.Fatal("cancelled draft accepted")
	}
	ask(draft, 200)
	ask(receipt, 200)
	now = now.Add(11 * time.Minute)
	if ask(confirm, 200).Status != "missing" {
		t.Fatal("expired draft accepted")
	}
	if rows, err := s.Store.TodayWork(t.Context(), project.ID); err != nil || len(rows) != 0 {
		t.Fatal("created before confirmation", err)
	}
	ask(draft, 200)
	ask(receipt, 200)
	confirm.Title = "replacement"
	confirm.Project = other.ID
	created := ask(confirm, 200)
	if created.Status != "created" || created.Title != draft.Title || created.ProjectID != project.ID || created.Number < 1 || created.Work == "" {
		t.Fatal(created)
	}
	if ask(confirm, 200).Status != "missing" {
		t.Fatal("confirmation reused")
	}
	ask(draft, 200)
	ask(receipt, 200)
	if got := ask(confirm, 200); got.Work != created.Work {
		t.Fatal("redelivery duplicated work")
	}
	rows, err := s.Store.TodayWork(t.Context(), project.ID)
	if err != nil || len(rows) != 1 || rows[0].Work.ControllerID != link.Human || rows[0].Work.Kind != "data-science" || rows[0].Work.State != "planned" || rows[0].Board.Description == nil || *rows[0].Board.Description != ticket.Description || rt.starts != 0 {
		t.Fatal("unexpected work", err)
	}
	addProjectMembers(t, s, other.ID, alice)
	if ask(draft, 200).Status != "project_required" {
		t.Fatal("selected ambiguous project")
	}
	draft.Project = project.Name
	draft.Event = "$new"
	receipt.Event = draft.Event
	receipt.ReplyTo = "$new-preview"
	confirm.ReplyTo = receipt.ReplyTo
	ask(draft, 200)
	ask(receipt, 200)
	checkStatus(t, request(t, s, "POST", "/v1/projects/"+project.ID+"/members", `{"email":"alice@example.com","role":"member","revision":2,"action":"revoke"}`), 200)
	ask(confirm, 404)
}

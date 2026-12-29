package matrix

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"agent-workbench/assistant/protocol"
	"agent-workbench/internal/api"
	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/projectplan"
	runtime "agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"agent-workbench/internal/store/storetest"
	"maunium.net/go/mautrix"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"
)

// Capture the proposed response at the SDK boundary. These tests exercise
// routing, authorization, board persistence and delivery, not Megolm itself.
type captureReply struct {
	mautrix.CryptoHelper
	body string
}

func (c *captureReply) Encrypt(_ context.Context, _ id.RoomID, _ event.Type, content any) (*event.EncryptedEventContent, error) {
	c.body = content.(*event.MessageEventContent).Body
	return &event.EncryptedEventContent{Algorithm: id.AlgorithmMegolmV1, MegolmCiphertext: []byte("fixture")}, nil
}

func conversation(t *testing.T) (*store.Store, func(string, id.EventID, ...string) id.EventID) {
	t.Helper()
	ctx := t.Context()
	db := storetest.Open(t)
	const botID = "@bot:test"
	const sender = "@alice:test"
	const room = "!chat:test"
	if _, err := db.RenameProject(ctx, "default", "Book Nook"); err != nil {
		t.Fatal(err)
	}
	if ok, err := db.SaveMatrixSettings(ctx, store.MatrixConfig{}, store.MatrixConfig{Bot: botID}); err != nil || !ok {
		t.Fatal(err)
	}
	link := store.MatrixLink{Bot: botID, Sender: sender, Owner: shared.SubscriptionIdentity("local", "operator"), Binding: "linked"}
	if ok, err := db.ApproveMatrixChat(ctx, link, room, 1); err != nil || !ok {
		t.Fatal(err)
	}
	order := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req protocol.Request
		if json.NewDecoder(r.Body).Decode(&req) != nil || req.Move != nil {
			t.Error("unexpected Today request")
		}
		shared.JSON(w, 200, protocol.Order{IDs: req.Eligible, Revision: 1})
	}))
	t.Cleanup(order.Close)
	token := strings.Repeat("m", 32)
	assistant, err := protocol.NewClient(order.URL, strings.Repeat("a", 32))
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(api.New(db, struct{ runtime.Runtime }{}, api.Config{Token: "control", DashboardLocalOperatorToken: "operator", MatrixToken: token, Assistant: assistant}).Handler())
	t.Cleanup(srv.Close)
	sent := make(chan id.EventID, 1)
	var seq int
	homeserver := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == "GET" && strings.HasSuffix(r.URL.Path, "/state"):
			fmt.Fprint(w, `[
    {"type":"m.room.encryption","state_key":"","content":{"algorithm":"m.megolm.v1.aes-sha2"}},
    {"type":"m.room.join_rules","state_key":"","content":{"join_rule":"invite"}},
    {"type":"m.room.history_visibility","state_key":"","content":{"history_visibility":"invited"}},
    {"type":"m.room.member","state_key":"@alice:test","content":{"membership":"join"}},
    {"type":"m.room.member","state_key":"@bot:test","content":{"membership":"join"}}
   ]`)
		case r.Method == "PUT" && strings.Contains(r.URL.Path, "/rooms/!chat:test/send/m.room.encrypted/"):
			seq++
			eventID := id.EventID(fmt.Sprintf("$bot%d", seq))
			sent <- eventID
			shared.JSON(w, 200, mautrix.RespSendEvent{EventID: eventID})
		default:
			t.Errorf("unexpected Matrix call %s %s", r.Method, r.URL.Path)
			w.WriteHeader(400)
		}
	}))
	t.Cleanup(homeserver.Close)
	client, err := mautrix.NewClient(homeserver.URL, botID, "test")
	if err != nil {
		t.Fatal(err)
	}
	capture := &captureReply{}
	client.Crypto = capture
	b := bot{client: client, revision: 1, control: controlClient(srv.URL, token), dashboard: "https://dashboard.test"}
	turn := 0
	ask := func(text string, replyTo id.EventID, want ...string) id.EventID {
		t.Helper()
		turn++
		msg := &event.MessageEventContent{MsgType: event.MsgText, Body: text}
		if replyTo != "" {
			msg.RelatesTo = (&event.RelatesTo{}).SetReplyTo(replyTo)
		}
		evt := &event.Event{ID: id.EventID(fmt.Sprintf("$user%d", turn)), RoomID: room, Sender: sender, Timestamp: time.Now().UnixMilli(), Content: event.Content{Parsed: msg},
			Mautrix: event.MautrixInfo{WasEncrypted: true, TrustSource: &id.Device{UserID: sender}, EventSource: event.SourceJoin | event.SourceTimeline}}
		capture.body = ""
		b.message(ctx, evt)
		var response id.EventID
		select {
		case response = <-sent:
		default:
		}
		t.Logf("%s → %s", text, capture.body)
		if response == "" || len(want) == 0 {
			t.Errorf("missing delivery for %q", text)
		}
		for _, part := range want {
			if !strings.Contains(strings.ToLower(capture.body), strings.ToLower(part)) {
				t.Errorf("%q missing %q", text, part)
			}
		}
		return response
	}
	return db, ask
}

func TestHermesBoardConversation(t *testing.T) {
	db, ask := conversation(t)
	ctx := t.Context()
	add := func(title, stage, state, description string) store.BoardItem {
		t.Helper()
		item, _, err := db.CreatePlannedTask(ctx, shared.BoardCreate{ProjectID: "default", Kind: "software", Title: title, Description: description, IdempotencyKey: state}, "", nil, time.Now())
		if err != nil {
			t.Fatal(err)
		}
		updated := item
		updated.State = state
		repo := orchestration.Repository{DB: db.DB}
		if err = repo.ReplaceWork(ctx, item, updated); err != nil {
			t.Fatal(err)
		}
		card, err := db.BoardItem(ctx, item.ProjectID, item.ID)
		if err != nil {
			t.Fatal(err)
		}
		card.Stage, card.ExecutionState = stage, state
		if err = db.SaveBoardItem(ctx, card, card.Revision); err != nil {
			t.Fatal(err)
		}
		return card
	}
	add("Fix CVEs and improve performance", "running", "draft", "Check dependencies and measure latency.")
	first := ask("What tasks do we need to do", "", "one open task", "Book Nook", "Fix CVEs", "Check dependencies", "running", "draft", "isn’t confirmed")
	ask("Is it actually running?", first, "Fix CVEs", "draft", "isn’t confirmed")
	checkout := add("Fix checkout", "review", "awaiting_review", "Verify the card payment flow.")
	add("Update docs", "running", "blocked", "Document the new checkout flow.")
	add("Publish notes", "done", "completed", "Share the release summary.")
	ask("What needs my attention?", "", "Review changes", "Fix checkout")
	ask("What's running?", "", "no tasks are running")
	ask("Which tickets are blocked?", "", "one blocked task", "Update docs")
	ask("What is ready for review in Book Nook?", "", "one task ready for review", "Fix checkout")
	ask("What have we finished?", "", "one completed task", "Publish notes")
	ask("Show me open tickets in Book Nook", "", "3 open tasks")
	ask("Tell me more", "", "Which task")
	ask("What needs to be done?", "", "3 open tasks")
	add("Import samples", "running", "running", "Load the observation data.")
	add("Rebuild index", "planned", "failed", "Refresh the search index.")
	add("Write tests", "planned", "planned", "Cover returning customers.")
	ask("What's running in Book Nook?", "", "one running task", "Import samples")
	ask("Which tasks are in progress?", "", "one task in progress", "Import samples")
	ask("What failed?", "", "one failed task", "Rebuild index")
	ask("Show planned tasks", "", "one planned task", "Write tests")
	ask("What's blocked or running?", "", "one status at a time")
	ask("Open ticket #1", "", "Fix CVEs", "draft")
	ask("What's the status of #2?", "", "Fix checkout", "Ready for review")
	// Change the card between turns to prove the follow-up reads fresh data.
	card, err := db.BoardItem(ctx, checkout.ProjectID, checkout.ID)
	if err != nil {
		t.Fatal(err)
	}
	details := "Verify checkout with an expired card."
	card.Description = &details
	if err := db.SaveBoardItem(ctx, card, card.Revision); err != nil {
		t.Fatal(err)
	}
	ask("What does it involve?", "", "Fix checkout", details)
	ask("Run task #1", "", "can’t start")
	ask("Cancel the run for #2", "", "can’t cancel")
	ask("Move #2 to done", "", "can’t edit")
	ask("Publish a note about the review", "", "can’t publish")
	ask("Show me the latest preview for #1", "", "can’t access")
	ask("Show me the run history for #2", "", "can’t read run history")
	ask("What's in my inbox?", "", "can’t read exchanges")
	ask("What can you do?", "", "ticket", "attention")
	rows, err := db.TodayWork(ctx, "default")
	if err != nil || len(rows) != 7 {
		t.Fatal("unexpected board change", err)
	}
	ask("Tell me about #2", "", "Fix checkout")
	owner := shared.SubscriptionIdentity("local", "operator")
	if err := db.UnlinkMatrix(ctx, owner, "@bot:test", "linked"); err != nil {
		t.Fatal(err)
	}
	link := store.MatrixLink{Bot: "@bot:test", Sender: "@alice:test", Owner: owner, Binding: "relinked"}
	if ok, err := db.ApproveMatrixChat(ctx, link, "!chat:test", 1); err != nil || !ok {
		t.Fatal("relink failed", err)
	}
	ask("Tell me more", "", "Which task")
}

func TestHermesTicketConversation(t *testing.T) {
	db, ask := conversation(t)
	draft := ask("Create a new ticket around the doing some datascince report on a squirrel dataset", "", "Book Nook", "data-science", "squirrel dataset", "reply")
	ask("yes", "", "reply")
	ask("yes", "$wrong", "active draft")
	rows, err := db.TodayWork(t.Context(), "default")
	if err != nil || len(rows) != 0 {
		t.Fatal("premature creation", err)
	}
	ask("Yes, create it", draft, "Created Book Nook #1", "Planned", "/team?work=")
	ask("Has it started?", "", "squirrel dataset", "planned")
	ask("Tell me about #1", "", "squirrel dataset", "notebook", "planned")
	second := ask("Can you add a ticket in Book Nook: Improve onboarding?", "", "draft", "Improve onboarding")
	ask("No", second, "discarded")
	rows, err = db.TodayWork(t.Context(), "default")
	if err != nil || len(rows) != 1 || rows[0].Work.Kind != "data-science" || rows[0].Work.State != "planned" || rows[0].Work.LatestAttemptID != "" {
		t.Fatal("unexpected board state", err)
	}
}

func TestRecentTaskScope(t *testing.T) {
	var recent recentTasks
	now := time.Now()
	q := protocol.MatrixRequest{Room: "!chat:test", Sender: "@alice:test", Command: "follow_up"}
	one := protocol.MatrixResponse{Total: 1, Binding: "original", Tasks: []protocol.MatrixTask{{Number: 5, ProjectID: "book"}}}
	recent.remember(q, one, "$result", now)
	check := func(room, sender, reply string, at time.Time, ok bool) {
		t.Helper()
		req := q
		req.Room, req.Sender, req.ReplyTo = room, sender, reply
		recent.resolve(&req, at)
		if ok {
			if req.Command != "tasks" || req.Project != "book" || req.Number != 5 || req.Binding != "original" {
				t.Error("missing original ticket and account reference")
			}
		} else if req.Command != "which_task" || req.Project != "" || req.Number != 0 || req.Binding != "" {
			t.Error("used a ticket outside its conversation")
		}
	}
	check("!elsewhere:test", q.Sender, "", now, false)
	check(q.Room, "@bob:test", "", now, false)
	check(q.Room, q.Sender, "$other", now, false)
	check(q.Room, q.Sender, "$result", now, true)
	check(q.Room, q.Sender, "", now.Add(10*time.Minute), false)
	recent.remember(q, protocol.MatrixResponse{Total: 2, Binding: one.Binding, Tasks: one.Tasks}, "$list", now)
	check(q.Room, q.Sender, "", now, false)
}

func TestImportedProjectStandup(t *testing.T) {
	db, ask := conversation(t)
	plan := projectplan.Plan{Version: 1, Name: "Book Club", Tasks: []projectplan.Task{{Title: "Choose an author", Kind: "software", Priority: "normal"}}}
	if err := db.ImportProject(t.Context(), shared.Project{ID: "club", Name: plan.Name, PlanDigest: plan.Digest(), CreatedAt: time.Now().UTC()}, "club-import", plan); err != nil {
		t.Fatal(err)
	}
	ask("Show tasks in Book Club", "", "Book Club", "Choose an author")
	draft := ask("Create a ticket in Book Club: Pick a date", "", "draft", "Book Club", "Pick a date")
	ask("yes", draft, "Created Book Club #2", "planned")
}

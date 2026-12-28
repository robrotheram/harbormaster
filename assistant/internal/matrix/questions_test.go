package matrix

import (
	"strings"
	"testing"
	"time"

	"agent-workbench/assistant/protocol"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"
)

func TestQuestions(t *testing.T) {
	for _, tc := range []struct {
		text, cmd, project string
		number             int
	}{
		{"What tasks do we need to do", "tasks", "", 0},
		{"What's on the board?", "tasks", "", 0},
		{"What's left to do?", "tasks", "", 0},
		{"Show me the open tickets in Book Nook", "tasks", "book nook", 0},
		{"Tell me about #3", "tasks", "", 3},
		{"Status of ticket 12 in Book Nook?", "tasks", "book nook", 12},
		{"What needs my attention?", "today", "", 0},
		{"What should I do today?", "today", "", 0},
		{"!today", "today", "", 0},
		{"!help", "help", "", 0},
		{"!unlink", "unlink", "", 0},
		{"please unlink", "", "", 0},
		{"Thanks", "", "", 0},
	} {
		if q := understand(tc.text); q.Command != tc.cmd || q.Project != tc.project || q.Number != tc.number {
			t.Errorf("%q returned %+v", tc.text, q)
		}
	}
}
func TestReplyIgnoresQuotedMessage(t *testing.T) {
	now := time.Now()
	msg := &event.MessageEventContent{MsgType: event.MsgText, Body: "> <@bot:test> !unlink\n\nWhat tasks do we need to do?", RelatesTo: (&event.RelatesTo{}).SetReplyTo("$original")}
	evt := event.Event{ID: "$test", Sender: "@alice:test", Timestamp: now.UnixMilli(), Mautrix: event.MautrixInfo{WasEncrypted: true, TrustSource: &id.Device{UserID: "@alice:test"}, EventSource: event.SourceJoin | event.SourceTimeline}, Content: event.Content{Parsed: msg}}
	if question(&evt, now).Command != "tasks" {
		t.Fatal("reply rejected")
	}
	msg.RelatesTo = (&event.RelatesTo{}).SetReplace("$original")
	if question(&evt, now).Command != "" {
		t.Fatal("edit accepted")
	}
}
func TestBoardSummary(t *testing.T) {
	task := protocol.MatrixTask{Project: "Book Nook", Title: "Fix CVEs and improve performance", Stage: "running", State: "draft", Description: "- Audit dependencies\n- Profile key flows"}
	got := formatTasks(understand("What tasks do we need to do"), protocol.MatrixResponse{Tasks: []protocol.MatrixTask{task}, Total: 1})
	for _, part := range []string{"one open task", task.Project, task.Title, task.Description, "running", "draft", "isn’t confirmed"} {
		if !strings.Contains(got, part) {
			t.Errorf("missing %q in %q", part, got)
		}
	}
}

func TestTicketDraft(t *testing.T) {
	for _, tc := range []struct{ message, project, title string }{
		{"Create a new ticket around the doing some datascince report on a squirrel dataset", "", "Prepare a data science report on a squirrel dataset"},
		{"Could you please file an issue in Book Nook: fix CVEs in the parser?", "Book Nook", "Fix CVEs in the parser"},
		{"Create a ticket for research on battery life", "", "Research on battery life"},
		{"Add a task to upgrade dependencies", "", "Upgrade dependencies"},
	} {
		q := understand(tc.message)
		if q.Command != "draft" || q.Title != tc.title || q.Project != tc.project {
			t.Errorf("%q returned %+v", tc.message, q)
		}
	}
	if understand("yes").Command == "confirm" {
		t.Fatal("accepted a standalone confirmation")
	}
	now := time.Now()
	msg := &event.MessageEventContent{MsgType: event.MsgText, Body: "> <@bot:test> Draft\n\nYes!", RelatesTo: (&event.RelatesTo{}).SetReplyTo("$draft")}
	evt := event.Event{ID: "$confirmation", Sender: "@alice:test", Timestamp: now.UnixMilli(), Mautrix: event.MautrixInfo{WasEncrypted: true, TrustSource: &id.Device{UserID: "@alice:test"}, EventSource: event.SourceJoin | event.SourceTimeline}, Content: event.Content{Parsed: msg}}
	if q := question(&evt, now); q.Command != "confirm" || q.ReplyTo != "$draft" {
		t.Fatalf("wrong draft %+v", q)
	}
	msg.Body = "no"
	if question(&evt, now).Command != "cancel" {
		t.Fatal("ignored cancel")
	}
	msg.Body = "yes"
	evt.Mautrix.WasEncrypted = false
	if question(&evt, now).Command != "" {
		t.Fatal("accepted a plaintext confirmation")
	}
}

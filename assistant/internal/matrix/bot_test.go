package matrix

import (
	"testing"
	"time"

	"agent-workbench/assistant/protocol"
	"maunium.net/go/mautrix"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"
)

func TestPrivateAudience(t *testing.T) {
	const bot = "@assistant:test"
	const alice = "@alice:test"
	joined := &event.Event{Content: event.Content{Parsed: &event.MemberEventContent{Membership: event.MembershipJoin}}}
	state := mautrix.RoomStateMap{
		event.StateMember:            {alice: joined, bot: joined},
		event.StateJoinRules:         {"": {Content: event.Content{Parsed: &event.JoinRulesEventContent{JoinRule: "invite"}}}},
		event.StateEncryption:        {"": {Content: event.Content{Parsed: &event.EncryptionEventContent{Algorithm: id.AlgorithmMegolmV1}}}},
		event.StateHistoryVisibility: {"": {Content: event.Content{Parsed: &event.HistoryVisibilityEventContent{HistoryVisibility: "shared"}}}},
	}
	if !privateRoom(state, bot, alice) {
		t.Fatal("expected direct chat")
	}
	state[event.StateMember]["@bob:test"] = joined
	if privateRoom(state, bot, alice) {
		t.Fatal("group room accepted")
	}
	delete(state[event.StateMember], "@bob:test")
	for _, key := range []event.Type{event.StateJoinRules, event.StateEncryption, event.StateHistoryVisibility} {
		old := state[key]
		delete(state, key)
		if privateRoom(state, bot, alice) {
			t.Fatal("missing room state", key)
		}
		state[key] = old
	}
	state[event.StateJoinRules][""].Content.AsJoinRules().JoinRule = "public"
	if privateRoom(state, bot, alice) {
		t.Fatal("public room accepted")
	}
}

func TestCommandsRequireFreshEncryptedText(t *testing.T) {
	now := time.Now()
	evt := event.Event{ID: "$test", Sender: "@alice:test", Timestamp: now.UnixMilli(),
		Mautrix: event.MautrixInfo{WasEncrypted: true, TrustSource: &id.Device{UserID: "@alice:test"}, EventSource: event.SourceJoin | event.SourceTimeline},
		Content: event.Content{Parsed: &event.MessageEventContent{MsgType: event.MsgText, Body: "!today"}}}
	if cmd := question(&evt, now); cmd.Command != "today" {
		t.Fatal(cmd)
	}
	for _, change := range []func(*event.Event){
		func(e *event.Event) { e.Mautrix.WasEncrypted = false },
		func(e *event.Event) { e.Mautrix.ForwardedKeys = true },
		func(e *event.Event) { e.Mautrix.TrustState = id.TrustStateDeviceKeyMismatch },
		func(e *event.Event) { e.Sender = "@bob:test" },
		func(e *event.Event) { e.Timestamp = 0 },
		func(e *event.Event) { e.Mautrix.TrustSource = nil },
		func(e *event.Event) { e.Mautrix.EventSource = event.SourceLeave | event.SourceTimeline },
	} {
		other := evt
		change(&other)
		if cmd := question(&other, now); cmd.Command != "" {
			t.Fatal("accepted", other)
		}
	}
	if text := formatToday([]protocol.Action{{Project: "Shop", Action: "Review changes", Number: 3, Title: "Cart\nfix"}, {Project: "Labs", Action: "Check run"}}); text != "1. Review changes · Shop #3 · Cart fix\n2. Check run · Labs" {
		t.Fatal(text)
	}
}

func TestHomeserverOrigin(t *testing.T) {
	if !origin("https://matrix.example.org", false) || !origin("http://controlplane:8080", true) {
		t.Fatal("valid origin rejected")
	}
	for _, raw := range []string{"http://matrix.example.org", "https://token@matrix.example.org", "https://matrix.example.org/redirect", "https://matrix.example.org?key=secret"} {
		if origin(raw, false) {
			t.Errorf("accepted %q", raw)
		}
	}
}

func TestHomeserverSocket(t *testing.T) {
	for _, address := range []string{"127.0.0.1:443", "[::1]:443", "[::ffff:10.1.1.1]:443", "192.168.1.2:443", "169.254.169.254:443", "100.65.0.1:443"} {
		if publicSocket("tcp", address, nil) == nil {
			t.Fatalf("accepted %s", address)
		}
	}
	if publicSocket("tcp", "1.1.1.1:443", nil) != nil {
		t.Fatal("public destination rejected")
	}
}

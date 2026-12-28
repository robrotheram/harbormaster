// Package matrix handles encrypted, private task and Today conversations.
package matrix

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"agent-workbench/assistant/protocol"
	"maunium.net/go/mautrix"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"
)

type bot struct {
	recent    recentTasks
	revision  int64
	dashboard string
	client    *mautrix.Client
	control   func(context.Context, protocol.MatrixRequest) (protocol.MatrixResponse, error)
}

func controlClient(origin, token string) func(context.Context, protocol.MatrixRequest) (protocol.MatrixResponse, error) {
	client := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{IdleConnTimeout: time.Minute}, CheckRedirect: noRedirect}
	return func(ctx context.Context, in protocol.MatrixRequest) (protocol.MatrixResponse, error) {
		var out protocol.MatrixResponse
		data, err := json.Marshal(in)
		if err != nil {
			return out, err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, origin+protocol.MatrixPath, bytes.NewReader(data))
		if err != nil {
			return out, err
		}
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		resp, err := client.Do(req)
		if err != nil {
			return out, err
		}
		defer resp.Body.Close()
		if resp.StatusCode != 200 {
			return out, errors.New("Matrix request declined")
		}
		err = json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&out)
		return out, err
	}
}

func (b *bot) request(evt *event.Event, cmd string) protocol.MatrixRequest {
	return protocol.MatrixRequest{Revision: b.revision, Sender: string(evt.Sender), Room: string(evt.RoomID), Bot: string(b.client.UserID), Command: cmd}
}

func (b *bot) invite(ctx context.Context, evt *event.Event) {
	member := evt.Content.AsMember()
	if evt.Mautrix.EventSource&event.SourceInvite == 0 || evt.GetStateKey() != string(b.client.UserID) || member.Membership != event.MembershipInvite || !member.IsDirect {
		return
	}
	if _, err := b.control(ctx, b.request(evt, "invite")); err != nil {
		return
	}
	if _, err := b.client.JoinRoom(ctx, string(evt.RoomID), &mautrix.ReqJoinRoom{Via: []string{evt.Sender.Homeserver()}}); err != nil {
		log.Print("Matrix direct invitation could not be accepted")
	}
}

// Reject even former third participants. Reusing a group room for private
// delivery could expose history or an existing outbound session to others.
func privateRoom(state mautrix.RoomStateMap, bot, sender id.UserID) bool {
	encryption := state[event.StateEncryption][""]
	join := state[event.StateJoinRules][""]
	history := state[event.StateHistoryVisibility][""]
	if bot == sender || encryption == nil || join == nil || history == nil {
		return false
	}
	if encryption.Content.AsEncryption().Algorithm != id.AlgorithmMegolmV1 || join.Content.AsJoinRules().JoinRule != "invite" {
		return false
	}
	switch history.Content.AsHistoryVisibility().HistoryVisibility {
	case "joined", "invited", "shared":
	default:
		return false
	}
	members := state[event.StateMember]
	if len(members) != 2 {
		return false
	}
	for _, user := range []id.UserID{bot, sender} {
		member := members[string(user)]
		if member == nil || member.Content.AsMember().Membership != event.MembershipJoin {
			return false
		}
	}
	return true
}

func (b *bot) private(ctx context.Context, evt *event.Event) bool {
	state, err := b.client.State(ctx, evt.RoomID)
	return err == nil && privateRoom(state, b.client.UserID, evt.Sender)
}

func question(evt *event.Event, now time.Time) protocol.MatrixRequest {
	info := evt.Mautrix
	device := info.TrustSource
	age := now.Sub(time.UnixMilli(evt.Timestamp))
	if evt.ID == "" || age > 10*time.Minute || age < -time.Minute {
		return protocol.MatrixRequest{}
	}
	const timeline = event.SourceTimeline | event.SourceJoin
	if !info.WasEncrypted || info.EventSource&timeline != timeline || info.ForwardedKeys {
		return protocol.MatrixRequest{}
	}
	if info.TrustState < 0 || device == nil || device.UserID != evt.Sender || device.Deleted {
		return protocol.MatrixRequest{}
	}
	msg := evt.Content.AsMessage()
	if msg.MsgType != event.MsgText || len(msg.Body) > 8192 {
		return protocol.MatrixRequest{}
	}
	body := msg.Body
	if msg.RelatesTo != nil {
		if msg.RelatesTo.Type != "" || msg.RelatesTo.GetReplyTo() == "" {
			return protocol.MatrixRequest{}
		}
		body = event.TrimReplyFallbackText(body)
		switch strings.ToLower(strings.Trim(strings.TrimSpace(body), " .!")) {
		case "yes", "yes please", "confirm", "create it", "yes, create it":
			return protocol.MatrixRequest{Command: "confirm", ReplyTo: string(msg.RelatesTo.GetReplyTo())}
		case "no", "cancel", "discard":
			return protocol.MatrixRequest{Command: "cancel", ReplyTo: string(msg.RelatesTo.GetReplyTo())}
		}
	}
	if len(body) > 512 {
		return protocol.MatrixRequest{}
	}
	return understand(body)
}

func (b *bot) message(ctx context.Context, evt *event.Event) {
	if evt.Sender == b.client.UserID {
		return
	}
	req := question(evt, time.Now())
	if req.Command == "" {
		return
	}
	req.Event, req.Room, req.Sender, req.Bot, req.Revision = string(evt.ID), string(evt.RoomID), string(evt.Sender), string(b.client.UserID), b.revision
	if req.Command == "follow_up" {
		req.ReplyTo = string(evt.Content.AsMessage().RelatesTo.GetReplyTo())
	}
	b.answer(ctx, req)
}

func (b *bot) answer(ctx context.Context, req protocol.MatrixRequest) {
	if req.Bot != string(b.client.UserID) || req.Revision != b.revision {
		return
	}
	evt := &event.Event{ID: id.EventID(req.Event), RoomID: id.RoomID(req.Room), Sender: id.UserID(req.Sender)}
	if !b.private(ctx, evt) {
		return
	}
	var text, binding, formatted string
	draft := false
	following := req.Command == "follow_up"
	if following {
		b.recent.resolve(&req, time.Now())
	}
	var result protocol.MatrixResponse
	if answer, ok := localAnswers[req.Command]; ok {
		text = answer
	} else {
		var err error
		result, err = b.control(ctx, req)
		switch {
		case err != nil && following:
			text = localAnswers["which_task"]
		case err != nil:
			if req.Binding != "" {
				return
			}
			text = "I couldn’t complete that request. Check your Matrix connection and project access."
			if req.Command == "confirm" {
				text = "I couldn’t confirm creation. Check the board before retrying."
			}
		case result.Claim != "":
			if !origin(b.dashboard, strings.HasPrefix(b.dashboard, "http://127.0.0.1:") || strings.HasPrefix(b.dashboard, "http://localhost:")) {
				text = "Connect your account under Connections → Matrix in Harbormaster."
			} else {
				url := b.dashboard + "/app/connections?tab=matrix#matrix-connect=" + result.Claim
				text = "Connect this chat once and I’ll answer here. This link expires in 10 minutes.\n" + url
				formatted = `<a href="` + html.EscapeString(url) + `">Connect this chat to Harbormaster</a> and I’ll answer here. This link expires in 10 minutes.`
			}
		case result.Ticket != nil:
			if result.Binding == "" {
				return
			}
			binding = result.Binding
			text = ticketReply(*result.Ticket, b.dashboard)
			draft = result.Ticket.Status == "draft"
		case req.Command == "link":
			text = "Connected. What would you like to know about your work?"
		case req.Command == "unlink":
			text = "Disconnected from Harbormaster."
		case req.Command == "today" || req.Command == "tasks":
			if result.Binding == "" {
				return
			}
			binding = result.Binding
			text = formatToday(result.Items)
			if req.Command == "tasks" {
				text = formatTasks(req, result)
			}
		default:
			return
		}
	}
	reply := &event.MessageEventContent{MsgType: event.MsgNotice, Body: text}
	if formatted != "" {
		reply.Format = event.FormatHTML
		reply.FormattedBody = formatted
	}
	if req.Code == "" {
		reply.RelatesTo = (&event.RelatesTo{}).SetReplyTo(evt.ID)
	}
	// Encrypt explicitly to prevent any plaintext fallback. Recheck the
	// audience and account after the key exchange, including deferred replies.
	encrypted, err := b.client.Crypto.Encrypt(ctx, evt.RoomID, event.EventMessage, reply)
	if err != nil || !b.private(ctx, evt) {
		return
	}
	if binding != "" {
		check := b.request(evt, "check")
		check.Binding = binding
		if _, err := b.control(ctx, check); err != nil {
			return
		}
	}
	txn := fmt.Sprintf("today-%x", sha256.Sum256([]byte(evt.ID)))
	if req.Binding != "" && !following {
		txn += "-approved"
	}
	sent, err := b.client.SendMessageEvent(ctx, evt.RoomID, event.EventEncrypted, encrypted, mautrix.ReqSendEvent{TransactionID: txn})
	if err != nil {
		log.Print("Matrix reply could not be sent")
		return
	}
	b.recent.remember(req, result, sent.EventID, time.Now())
	if draft {
		receipt := b.request(evt, "preview_sent")
		receipt.Binding, receipt.Event, receipt.ReplyTo = binding, req.Event, string(sent.EventID)
		if _, err := b.control(ctx, receipt); err != nil {
			log.Print("Matrix draft confirmation unavailable")
		}
	}
}

func formatToday(items []protocol.Action) string {
	if len(items) == 0 {
		return "No actions need your attention."
	}
	var lines []string
	for i, a := range items {
		if i == 30 {
			lines = append(lines, fmt.Sprintf("%d more in Today.", len(items)-i))
			break
		}
		ref := a.Project
		if a.Number > 0 {
			ref += fmt.Sprintf(" #%d", a.Number)
		}
		line := fmt.Sprintf("%d. %s · %s", i+1, a.Action, ref)
		if a.Title != "" {
			line += " · " + a.Title
		}
		line = strings.Join(strings.Fields(line), " ")
		if runes := []rune(line); len(runes) > 200 {
			line = string(runes[:199]) + "…"
		}
		lines = append(lines, line)
	}
	return strings.Join(lines, "\n")
}

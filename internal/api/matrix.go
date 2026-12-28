package api

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	assistant "agent-workbench/assistant/protocol"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func (s *Server) matrixEnabled() bool {
	return s.cfg.Assistant != nil && len(s.cfg.MatrixToken) >= 32
}

func matrixDigest(code string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(code))) }

func (s *Server) matrixAccount(w http.ResponseWriter, r *http.Request) error {
	w.Header().Set("Cache-Control", "no-store")
	p := principalFrom(r)
	owner := p.subscriptionOwner()
	if owner == "" || !s.matrixEnabled() {
		return notFound
	}
	cfg, err := s.Store.MatrixSettings(r.Context())
	if err != nil {
		return storageUnavailable
	}
	bot := cfg.Bot
	var req struct{ Action, Sender, Claim string }
	if !decodeRouteBody(w, r, &req) {
		return nil
	}
	if bot == "" {
		if req.Action != "status" {
			return notFound
		}
		shared.JSON(w, 200, map[string]string{"bot": "", "sender": ""})
		return nil
	}
	ctx := r.Context()
	switch req.Action {
	case "preview", "approve":
		return s.matrixApproval(w, r, cfg, req.Action, req.Claim)
	case "link":
		if !assistant.ValidMatrixUser(req.Sender) || req.Sender == bot {
			return invalidRequest
		}
		code := rand.Text()
		link := store.MatrixLink{Owner: owner, Human: p.human.ID, Email: p.human.Email, Bot: bot, Sender: req.Sender, Binding: rand.Text()}
		ok, err := s.Store.StartMatrixLink(ctx, link, matrixDigest(code), s.now().Add(10*time.Minute).Unix())
		if err != nil {
			return storageUnavailable
		}
		if !ok {
			return featureError("MATRIX_ALREADY_LINKED")
		}
		shared.JSON(w, 200, map[string]string{"code": code})
		return nil
	case "cancel":
		if err := s.Store.CancelMatrixLink(ctx, owner, bot); err != nil {
			return storageUnavailable
		}
	case "unlink":
		if err := s.Store.UnlinkMatrix(ctx, owner, bot, ""); err != nil {
			return storageUnavailable
		}
	case "status":
	default:
		return invalidRequest
	}
	sender, err := s.Store.MatrixAccount(ctx, owner, bot)
	if err != nil {
		return storageUnavailable
	}
	shared.JSON(w, 200, map[string]string{"bot": bot, "sender": sender})
	return nil
}

// This route has its own service credential. Never let the bot choose a
// Harbormaster identity or pass through a dashboard write.
func (s *Server) matrixCommand(w http.ResponseWriter, r *http.Request) error {
	w.Header().Set("Cache-Control", "no-store")
	var req assistant.MatrixRequest
	if !shared.Decode(w, r, &req, 2048) {
		return nil
	}
	cfg, err := s.Store.MatrixSettings(r.Context())
	if err != nil {
		return storageUnavailable
	}
	if cfg.Bot == "" || req.Revision != cfg.Revision || req.Bot != cfg.Bot || !assistant.ValidMatrixUser(req.Sender) || req.Sender == req.Bot || !strings.HasPrefix(req.Room, "!") || len(req.Room) > 255 {
		return invalidRequest
	}
	ctx := r.Context()
	if req.Command == "invite" || req.Command == "link" {
		var ok bool
		var err error
		if req.Command == "invite" {
			ok, err = s.Store.MatrixPending(ctx, req.Bot, req.Sender, s.now().Unix())
		} else {
			ok, err = s.Store.ConfirmMatrixLink(ctx, req.Bot, req.Sender, req.Room, matrixDigest(req.Code), s.now().Unix())
		}
		if err != nil {
			return storageUnavailable
		}
		if !ok {
			return notFound
		}
		shared.JSON(w, 200, assistant.MatrixResponse{})
		return nil
	}
	link, err := s.Store.MatrixActor(ctx, req.Bot, req.Sender, req.Room)
	if errors.Is(err, store.ErrNotFound) {
		if (req.Command == "tasks" || req.Command == "today" || req.Command == "draft") && validQuestion(req) && req.Binding == "" {
			return s.offerMatrixApproval(w, req)
		}
		return notFound
	}
	if err != nil {
		return storageUnavailable
	}
	switch req.Command {
	case "tasks", "today", "draft", "preview_sent", "confirm", "cancel":
		if req.Binding != "" && req.Binding != link.Binding {
			return notFound
		}
		p := principal{human: shared.HumanIdentity{ID: link.Human, Email: link.Email}}
		if link.Human == "" {
			if s.cfg.DashboardLocalOperatorToken == "" {
				return notFound
			}
			p.localOperator, p.admin = true, true
		} else {
			if s.cfg.HumanSigningKey == "" {
				return notFound
			}
			p.admin = s.cfg.PlatformAdminEmails[link.Email]
		}
		if p.subscriptionOwner() != link.Owner {
			return notFound
		}
		ctx = context.WithValue(ctx, principalKey{}, p)
		if req.Command == "tasks" {
			return s.matrixTasks(w, r.WithContext(ctx), req, link.Binding)
		}
		if req.Command == "today" {
			return s.orderedToday(w, r.WithContext(ctx), nil, link.Binding)
		}
		return s.matrixTicket(w, r.WithContext(ctx), req, link.Binding)
	case "check":
		if req.Binding != link.Binding {
			return notFound
		}
	case "unlink":
		if err := s.Store.UnlinkMatrix(ctx, link.Owner, req.Bot, link.Binding); err != nil {
			return storageUnavailable
		}
	default:
		return invalidRequest
	}
	shared.JSON(w, 200, assistant.MatrixResponse{})
	return nil
}

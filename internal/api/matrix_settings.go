package api

import (
	"context"
	"crypto/rand"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"agent-workbench/assistant/protocol"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"agent-workbench/internal/subscriptions"
)

type matrixState struct {
	sync.Mutex
	report  protocol.MatrixReport
	seen    time.Time
	pending *pendingMatrixLogin
	claims  map[string]matrixClaim
	drafts  map[string]matrixDraft
	replies []matrixClaim
}

func matrixCredentialScope(c store.MatrixConfig) string {
	return "matrix-bot\x00" + c.Homeserver + "\x00" + c.Bot
}

func (s *Server) matrixSettings(w http.ResponseWriter, r *http.Request) error {
	w.Header().Set("Cache-Control", "no-store")
	p := principalFrom(r)
	if !s.matrixEnabled() || !p.admin || p.subscriptionOwner() == "" {
		return notFound
	}
	var input struct {
		Action, Homeserver, Bot, Token string
		Revision                       int64
	}
	if !decodeRouteBody(w, r, &input) {
		return nil
	}
	c, err := s.Store.MatrixSettings(r.Context())
	if err != nil {
		return storageUnavailable
	}
	switch input.Action {
	case "status":
	case "save", "login", "remove":
		if c.Revision != input.Revision {
			return featureError("MATRIX_CONFIG_CHANGED")
		}
		next := store.MatrixConfig{Revision: c.Revision + 1}
		if input.Action != "remove" {
			next.Homeserver = strings.TrimSuffix(strings.TrimSpace(input.Homeserver), "/")
			next.Bot = strings.TrimSpace(input.Bot)
			u, err := url.Parse(next.Homeserver)
			if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Path != "" || strings.ContainsAny(next.Homeserver, "?#") || len(next.Homeserver) > 2048 || !protocol.ValidMatrixUser(next.Bot) || input.Token == "" || len(input.Token) > 8192 || strings.ContainsAny(input.Token, " \t\r\n") {
				return invalidRequest
			}
			if input.Action == "login" {
				input.Token, err = s.matrixState.login(r.Context(), protocol.MatrixLogin{
					ID: rand.Text(), Homeserver: next.Homeserver, Bot: next.Bot, LoginToken: input.Token,
				})
				if err != nil {
					return err
				}
			}
			key, prefix := s.credentialWriteKey()
			encrypted, err := subscriptions.Seal(key, matrixCredentialScope(next), subscriptions.Credential{AccessToken: input.Token})
			if err != nil {
				return storageUnavailable
			}
			next.Credential = prefix + encrypted
		}
		ok, err := s.Store.SaveMatrixSettings(r.Context(), c, next)
		if err != nil {
			return storageUnavailable
		}
		if !ok {
			return featureError("MATRIX_CONFIG_CHANGED")
		}
		c = next
	default:
		return invalidRequest
	}
	status := "unconfigured"
	if c.Bot != "" {
		status = "waiting"
		s.matrixState.Lock()
		if s.matrixState.report.Revision == c.Revision && s.now().Sub(s.matrixState.seen) < 30*time.Second {
			status = s.matrixState.report.Status
		}
		s.matrixState.Unlock()
	}
	shared.JSON(w, 200, map[string]any{"homeserver": c.Homeserver, "bot": c.Bot, "revision": c.Revision, "status": status})
	return nil
}

// Hand off a one-time SSO token to the Matrix process. Only that process
// connects to the homeserver. A failed login leaves the saved device alone.
type pendingMatrixLogin struct {
	request protocol.MatrixLogin
	result  chan protocol.MatrixLoginResult
}

func (m *matrixState) login(ctx context.Context, login protocol.MatrixLogin) (string, error) {
	m.Lock()
	if m.pending != nil {
		m.Unlock()
		return "", featureError("MATRIX_LOGIN_BUSY")
	}
	pending := &pendingMatrixLogin{request: login, result: make(chan protocol.MatrixLoginResult, 1)}
	m.pending = pending
	m.Unlock()
	defer func() { m.Lock(); m.pending = nil; m.Unlock() }()
	ctx, cancel := context.WithTimeout(ctx, 22*time.Second)
	defer cancel()
	select {
	case <-ctx.Done():
		return "", shared.CodedError{Status: 503, Code: "MATRIX_LOGIN_TIMEOUT"}
	case result := <-pending.result:
		if result.WrongAccount {
			return "", shared.CodedError{Status: 400, Code: "MATRIX_ACCOUNT_MISMATCH"}
		}
		if result.Token == "" || len(result.Token) > 8192 || strings.ContainsAny(result.Token, " \t\r\n") {
			return "", shared.CodedError{Status: 400, Code: "MATRIX_LOGIN_FAILED"}
		}
		return result.Token, nil
	}
}

func (m *matrixState) exchange(result *protocol.MatrixLoginResult) *protocol.MatrixLogin {
	m.Lock()
	defer m.Unlock()
	p := m.pending
	if p == nil {
		return nil
	}
	if p.request.LoginToken != "" {
		request := p.request
		p.request.LoginToken = ""
		return &request
	}
	if result != nil && p.request.ID == result.ID {
		select {
		case p.result <- *result:
		default:
		}
	}
	return nil
}

// Credentials only cross the authenticated private bot connection.
func (s *Server) matrixPoll(w http.ResponseWriter, r *http.Request) error {
	w.Header().Set("Cache-Control", "no-store")
	var report protocol.MatrixReport
	if !shared.Decode(w, r, &report, 12<<10) {
		return nil
	}
	switch report.Status {
	case "idle", "connecting", "connected", "authentication", "encryption", "unreachable":
	default:
		return invalidRequest
	}
	c, err := s.Store.MatrixSettings(r.Context())
	if err != nil {
		return storageUnavailable
	}
	out := protocol.MatrixConfig{Revision: c.Revision}
	if c.Revision != report.Revision && c.Bot != "" {
		key, sealed := s.credentialReadKey(c.Credential)
		credential, err := subscriptions.Open(key, matrixCredentialScope(c), sealed)
		if err != nil {
			return storageUnavailable
		}
		out.Homeserver, out.Bot, out.Token = c.Homeserver, c.Bot, credential.AccessToken
	}
	out.Login = s.matrixState.exchange(report.Login)
	if c.Revision == report.Revision {
		s.matrixState.Lock()
		s.matrixState.report = protocol.MatrixReport{Revision: report.Revision, Status: report.Status}
		s.matrixState.seen = s.now()
		if report.Status == "connected" && out.Login == nil {
			out.Resume = s.matrixState.resume(c.Revision, s.now())
		}
		s.matrixState.Unlock()
	}
	shared.JSON(w, 200, out)
	return nil
}

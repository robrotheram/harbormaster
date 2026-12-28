package api

import (
	"crypto/rand"
	"net/http"
	"strings"
	"time"

	"agent-workbench/assistant/protocol"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

// Only a bounded, structured request and its Matrix audience survive while the
// browser confirms ownership. A draft may include a ticket title.
type matrixClaim struct {
	request protocol.MatrixRequest
	expires time.Time
}

func validQuestion(req protocol.MatrixRequest) bool {
	return strings.HasPrefix(req.Event, "$") && len(req.Event) <= 255 && req.Code == "" && len(req.Title) <= 512 && len(req.Project) <= 128 && req.Number >= 0
}

func (s *Server) offerMatrixApproval(w http.ResponseWriter, req protocol.MatrixRequest) error {
	token := rand.Text()
	m := &s.matrixState
	now := s.now()
	m.Lock()
	if m.claims == nil {
		m.claims = make(map[string]matrixClaim)
	}
	for k, c := range m.claims {
		if !now.Before(c.expires) || c.request.Sender == req.Sender && c.request.Room == req.Room {
			delete(m.claims, k)
		}
	}
	if len(m.claims) >= 256 {
		m.Unlock()
		return storageUnavailable
	}
	m.claims[matrixDigest(token)] = matrixClaim{req, now.Add(10 * time.Minute)}
	m.Unlock()
	shared.JSON(w, 200, protocol.MatrixResponse{Claim: token})
	return nil
}

func (s *Server) matrixApproval(w http.ResponseWriter, r *http.Request, cfg store.MatrixConfig, action, token string) error {
	m := &s.matrixState
	key := matrixDigest(token)
	m.Lock()
	claim, ok := m.claims[key]
	if action == "approve" {
		delete(m.claims, key)
	}
	m.Unlock()
	q := claim.request
	if !ok || !s.now().Before(claim.expires) || q.Revision != cfg.Revision || q.Bot != cfg.Bot {
		return notFound
	}
	if action == "approve" {
		p := principalFrom(r)
		link := store.MatrixLink{Owner: p.subscriptionOwner(), Human: p.human.ID, Email: p.human.Email, Bot: q.Bot, Sender: q.Sender, Binding: rand.Text()}
		linked, err := s.Store.ApproveMatrixChat(r.Context(), link, q.Room, q.Revision)
		if err != nil {
			return storageUnavailable
		}
		if !linked {
			return featureError("MATRIX_ALREADY_LINKED")
		}
		claim.request.Binding = link.Binding
		m.Lock()
		if len(m.replies) < 256 {
			m.replies = append(m.replies, claim)
		}
		m.Unlock()
	}
	shared.JSON(w, 200, map[string]string{"sender": q.Sender, "bot": q.Bot})
	return nil
}

// Called with matrixState locked by the active bot's settings poll.
func (m *matrixState) resume(revision int64, now time.Time) *protocol.MatrixRequest {
	for len(m.replies) > 0 {
		next := m.replies[0]
		m.replies[0] = matrixClaim{}
		m.replies = m.replies[1:]
		if next.request.Revision == revision && now.Before(next.expires) {
			return &next.request
		}
	}
	return nil
}

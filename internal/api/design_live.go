package api

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"time"

	"agent-workbench/internal/shared"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

type liveLaser struct {
	DiagramID string             `json:"diagram_id,omitempty"`
	ID        string             `json:"id"`
	Author    string             `json:"author"`
	Color     string             `json:"color,omitempty"`
	Point     *shared.BoardPoint `json:"point"`
}
type boardSubscriber struct {
	update chan struct{}
	lasers chan liveLaser
}
type designSubscribers struct {
	mu    sync.Mutex
	rooms map[string]map[*boardSubscriber]bool
}

func (h *designSubscribers) signal(project string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for peer := range h.rooms[project] {
		select {
		case peer.update <- struct{}{}:
		default:
		}
	}
}
func (h *designSubscribers) join(project string, presence bool) (*boardSubscriber, func()) {
	peer := &boardSubscriber{update: make(chan struct{}, 1)}
	if presence {
		peer.lasers = make(chan liveLaser, 32)
	}
	h.mu.Lock()
	if h.rooms == nil {
		h.rooms = make(map[string]map[*boardSubscriber]bool)
	}
	if h.rooms[project] == nil {
		h.rooms[project] = make(map[*boardSubscriber]bool)
	}
	h.rooms[project][peer] = true
	h.mu.Unlock()
	h.signal(project)
	return peer, func() {
		h.mu.Lock()
		delete(h.rooms[project], peer)
		if len(h.rooms[project]) == 0 {
			delete(h.rooms, project)
		}
		h.mu.Unlock()
		h.signal(project)
	}
}
func (h *designSubscribers) point(project string, sender *boardSubscriber, laser liveLaser) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for peer := range h.rooms[project] {
		if peer == sender || peer.lasers == nil {
			continue
		}
		// Pointers are ephemeral. A slow socket must never block durable room updates.
		select {
		case peer.lasers <- laser:
		default:
		}
	}
}
func (s *Server) designLive(w http.ResponseWriter, r *http.Request) {
	actor, ok := s.projectHumanActor(w, r)
	if !ok {
		return
	}
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	project := r.PathValue("id")
	presence := r.URL.Query().Get("presence") == "1"
	peer, leave := s.designEvents.join(project, presence)
	defer leave()
	ctx, cancel := context.WithTimeout(r.Context(), time.Minute)
	defer cancel()
	if presence {
		conn.SetReadLimit(2048)
		id := shared.NewID("laser_")
		go func() {
			defer cancel()
			defer s.designEvents.point(project, peer, liveLaser{ID: id, Author: actor})
			var last time.Time
			active := false
			for {
				var message struct {
					DiagramID string             `json:"diagram_id,omitempty"`
					Type      string             `json:"type"`
					Color     string             `json:"color"`
					Point     *shared.BoardPoint `json:"point"`
				}
				if err := wsjson.Read(ctx, conn, &message); err != nil {
					return
				}
				if (message.DiagramID != "" && !shared.ValidID(message.DiagramID)) || message.Type != "laser" || (message.Point != nil && !message.Point.Valid()) {
					return
				}
				now := time.Now()
				if message.Point != nil && now.Sub(last) < 35*time.Millisecond {
					continue
				}
				if message.Point == nil && !active {
					continue
				}
				active = message.Point != nil
				if active {
					last = now
				}
				laser := liveLaser{DiagramID: message.DiagramID, ID: id, Author: actor, Point: message.Point}
				if active && boardColor.MatchString(message.Color) {
					laser.Color = strings.ToLower(message.Color)
				}
				s.designEvents.point(project, peer, laser)
			}
		}()
	} else {
		ctx = conn.CloseRead(ctx)
	}
	s.streamDesignUpdates(ctx, conn, project, peer)
}
func (s *Server) streamDesignUpdates(ctx context.Context, conn *websocket.Conn, project string, peer *boardSubscriber) {
	for {
		var message any
		select {
		case <-ctx.Done():
			return
		case <-peer.update:
			s.designEvents.mu.Lock()
			count := len(s.designEvents.rooms[project])
			s.designEvents.mu.Unlock()
			message = map[string]int{"connections": count}
		case laser := <-peer.lasers:
			message = struct {
				Laser liveLaser `json:"laser"`
			}{laser}
		}
		send, done := context.WithTimeout(ctx, 3*time.Second)
		err := wsjson.Write(send, conn, message)
		done()
		if err != nil {
			return
		}
	}
}

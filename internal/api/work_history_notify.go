package api

import (
	"context"
	"sync"
)

// The database owns the attempt. Signals only shorten waits for the next
// read, so a missed signal (including a restart) never loses an event.
type attemptTarget struct {
	project, work, id string
	completion        bool
}

type attemptUpdates struct {
	mu        sync.Mutex
	listeners map[string]map[*attemptListener]struct{}
	pending   map[attemptTarget]bool
	ready     chan attemptTarget
}

type attemptListener struct{ cancel context.CancelFunc }

// Register before reading the receipt. Assignment or completion also
// interrupts a worker long poll when no more records will be written.
func (u *attemptUpdates) listen(ctx context.Context, id string) (context.Context, func()) {
	ctx, cancel := context.WithCancel(ctx)
	peer := &attemptListener{cancel}
	u.mu.Lock()
	if u.listeners == nil {
		u.listeners = make(map[string]map[*attemptListener]struct{})
	}
	if u.listeners[id] == nil {
		u.listeners[id] = make(map[*attemptListener]struct{})
	}
	u.listeners[id][peer] = struct{}{}
	u.mu.Unlock()
	return ctx, func() {
		cancel()
		u.mu.Lock()
		defer u.mu.Unlock()
		delete(u.listeners[id], peer)
		if len(u.listeners[id]) == 0 {
			delete(u.listeners, id)
		}
	}
}

func (u *attemptUpdates) changed(id string) {
	u.mu.Lock()
	listeners := u.listeners[id]
	delete(u.listeners, id)
	u.mu.Unlock()
	for peer := range listeners {
		peer.cancel()
	}
}

// The first queue entry starts a submission. A terminal history record
// is a separate hint, even if a fast worker finishes before the original
// dispatch returns. Multiple viewers can report the same hint.
func (u *attemptUpdates) schedule(target attemptTarget) bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.pending[target] {
		return true
	}
	select {
	case u.ready <- target:
		if u.pending == nil {
			u.pending = make(map[attemptTarget]bool)
		}
		u.pending[target] = true
		return true
	default:
		return false
	}
}

func (u *attemptUpdates) handled(target attemptTarget) {
	u.mu.Lock()
	delete(u.pending, target)
	u.mu.Unlock()
}

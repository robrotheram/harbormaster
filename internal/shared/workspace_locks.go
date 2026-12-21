package shared

import (
	"sort"
	"sync"
)

type lockEntry struct {
	mu         sync.Mutex
	references int
}

// WorkspaceLocks serializes operations on overlapping sets of workers.
type WorkspaceLocks struct {
	locksMu sync.Mutex
	locks   map[string]*lockEntry
}

// Lock acquires workspace locks in stable order, including both ends of handoffs.
func (c *WorkspaceLocks) Lock(ids ...string) func() {
	return c.acquire(false, ids)
}

// TryLock skips the entire set when any key has a holder or a waiter. This
// lets a caller already holding another workspace look for idle capacity
// without waiting on a second start or a handoff in the opposite direction.
func (c *WorkspaceLocks) TryLock(ids ...string) func() {
	return c.acquire(true, ids)
}

func (c *WorkspaceLocks) acquire(try bool, ids []string) func() {
	ids = append([]string(nil), ids...)
	sort.Strings(ids)
	locks := []*lockEntry{}
	keys := []string{}
	c.locksMu.Lock()
	if c.locks == nil {
		c.locks = map[string]*lockEntry{}
	}
	if try {
		for _, id := range ids {
			if c.locks[id] != nil {
				c.locksMu.Unlock()
				return nil
			}
		}
	}
	for i, id := range ids {
		if i > 0 && id == ids[i-1] {
			continue
		}
		m := c.locks[id]
		if m == nil {
			m = &lockEntry{}
			c.locks[id] = m
		}
		m.references++
		keys = append(keys, id)
		locks = append(locks, m)
	}
	if !try {
		c.locksMu.Unlock()
	}
	for _, m := range locks {
		m.mu.Lock()
	}
	if try {
		// Every entry was new. Acquire them before publishing them to waiters.
		c.locksMu.Unlock()
	}
	return func() {
		for i := len(locks) - 1; i >= 0; i-- {
			locks[i].mu.Unlock()
		}
		c.locksMu.Lock()
		defer c.locksMu.Unlock()
		for i, m := range locks {
			m.references--
			if m.references == 0 {
				delete(c.locks, keys[i])
			}
		}
	}
}

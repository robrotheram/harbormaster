// Package today applies a user's manual order to a complete snapshot of actions.
package today

import (
	"slices"

	"agent-workbench/assistant/protocol"
)

// Reconcile keeps the relative order of surviving actions. A stale move never
// changes the list, even when the user moved the item that just disappeared.
func Reconcile(old protocol.Order, req protocol.Request) (protocol.Order, error) {
	eligible := make(map[string]bool, len(req.Eligible))
	for _, id := range req.Eligible {
		eligible[id] = true
	}
	ids := make([]string, 0, len(eligible))
	for _, id := range old.IDs {
		if eligible[id] {
			ids = append(ids, id)
			delete(eligible, id)
		}
	}
	for _, id := range req.Eligible {
		if eligible[id] {
			ids = append(ids, id)
			delete(eligible, id)
		}
	}
	if m := req.Move; m != nil {
		from := slices.Index(ids, m.ID)
		if m.Revision != old.Revision || !slices.Equal(ids, old.IDs) || from < 0 {
			return old, protocol.ErrConflict
		}
		ids = slices.Delete(ids, from, from+1)
		to := len(ids)
		if m.Before != nil {
			to = slices.Index(ids, *m.Before)
			if to < 0 {
				return old, protocol.ErrConflict
			}
		}
		ids = slices.Insert(ids, to, m.ID)
	}
	if !slices.Equal(ids, old.IDs) {
		old.Revision++
	}
	old.IDs = ids
	return old, nil
}

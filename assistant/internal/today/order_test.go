package today

import (
	"errors"
	"slices"
	"testing"

	"agent-workbench/assistant/protocol"
)

func TestManualOrder(t *testing.T) {
	old := protocol.Order{Revision: 3, IDs: []string{"b", "a", "c"}}
	a, c, missing := "a", "c", "missing"
	for _, tc := range []struct {
		name     string
		ids      []string
		move     *protocol.Move
		want     []string
		revision int64
	}{
		{"poll", []string{"a", "b", "c"}, nil, old.IDs, 3},
		{"add and remove", []string{"a", "b", "d"}, nil, []string{"b", "a", "d"}, 4},
		{"empty", []string{}, nil, []string{}, 4},
		{"last", old.IDs, &protocol.Move{Revision: 3, ID: "b"}, []string{"a", "c", "b"}, 4},
		{"up", old.IDs, &protocol.Move{Revision: 3, ID: "c", Before: &a}, []string{"b", "c", "a"}, 4},
		{"noop", old.IDs, &protocol.Move{Revision: 3, ID: "a", Before: &c}, old.IDs, 3},
		{"stale", old.IDs, &protocol.Move{Revision: 2, ID: "a"}, nil, 0},
		{"new action", []string{"a", "b", "c", "d"}, &protocol.Move{Revision: 3, ID: "a"}, nil, 0},
		{"lost access", []string{"b", "c"}, &protocol.Move{Revision: 3, ID: "a"}, nil, 0},
		{"unknown anchor", old.IDs, &protocol.Move{Revision: 3, ID: "a", Before: &missing}, nil, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := Reconcile(old, protocol.Request{Eligible: tc.ids, Move: tc.move})
			if tc.want == nil {
				if !errors.Is(err, protocol.ErrConflict) {
					t.Fatalf("expected conflict, got %v", err)
				}
				return
			}
			if err != nil || !slices.Equal(got.IDs, tc.want) || got.Revision != tc.revision {
				t.Fatalf("%+v %v", got, err)
			}
		})
	}
}

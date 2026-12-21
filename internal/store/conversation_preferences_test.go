package store

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
)

func TestConversationPinsFollowArchivedMainAndProjectDeletion(t *testing.T) {
	t.Parallel()
	s := openStore(t, filepath.Join(t.TempDir(), "conversation-pins.db"))
	ctx := t.Context()
	const project = "project_pins"
	if err := s.CreateProject(ctx, shared.Project{ID: project, Name: "Conversations"}, "pins"); err != nil {
		t.Fatal(err)
	}
	for _, actor := range []string{"alice", "bob"} {
		if err := s.SetConversationPin(ctx, project, actor, "design", "", true); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.ChangeOwnedDesignThreadState(ctx, project, "alice", "", "archived", 0); err != nil {
		t.Fatal(err)
	}
	pins, err := s.ConversationPins(ctx, project, "alice")
	if err != nil || len(pins) != 1 || !strings.HasPrefix(pins[0], "design:thread_") {
		t.Fatal("archive lost its pin or pinned a new conversation", pins, err)
	}
	archived := strings.TrimPrefix(pins[0], "design:")
	if err := s.ChangeOwnedDesignThreadState(ctx, project, "alice", archived, "deleted", 1); err != nil {
		t.Fatal(err)
	}
	if pins, err := s.ConversationPins(ctx, project, "alice"); err != nil || len(pins) != 0 {
		t.Fatal("deleted thread kept its pin", pins, err)
	}
	if err := s.SetConversationPin(ctx, project, "alice", "design", archived, true); !errors.Is(err, ErrNotFound) {
		t.Fatal("deleted conversation could be pinned", err)
	}
	if pins, err := s.ConversationPins(ctx, project, "bob"); err != nil || len(pins) != 1 || pins[0] != "design:" {
		t.Fatal("another member's main pin changed", pins, err)
	}
	if err := s.DeleteStopped(ctx, nil, project); err != nil {
		t.Fatal(err)
	}
	if pins, err := s.ConversationPins(ctx, project, "bob"); err != nil || len(pins) != 0 {
		t.Fatal("deleted project kept its pins", pins, err)
	}
	if err := s.SetConversationPin(ctx, project, "bob", "design", "", true); !errors.Is(err, ErrNotFound) {
		t.Fatal("deleted project accepted a new pin", err)
	}
}

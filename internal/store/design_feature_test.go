package store

import (
	"errors"
	"fmt"
	"sync"
	"testing"

	"agent-workbench/internal/shared"
)

func testFeatureDesignThreads(t *testing.T, s *Store) {
	ctx := t.Context()
	const project = "prj_feature_discussion"
	if err := s.CreateProject(ctx, shared.Project{ID: project, Name: "Checkout"}, "prj-feature-discussion"); err != nil {
		t.Fatal(err)
	}
	f := Feature{ProjectID: project, ID: "feature_checkout", FeatureBrief: FeatureBrief{Title: "Guest checkout"}}
	work := &shared.BoardCreate{ProjectID: project, Title: "Accept guest orders", Kind: "software", IdempotencyKey: "order"}
	if err := s.SaveFeature(ctx, &f, work, "bob"); err != nil {
		t.Fatal(err)
	}
	statuses, err := s.FeatureTaskStatuses(ctx, f, "bob")
	if err != nil || len(statuses) != 1 || statuses[0].Title != work.Title || statuses[0].State != "planned" || !statuses[0].YouControl || !statuses[0].OpenReview {
		t.Fatal(statuses, err)
	}
	open := func(actor, thread string) (DesignThread, error) {
		return s.CreateOwnedDesignThread(ctx, project, actor, DesignThread{ID: thread, FeatureID: f.ID})
	}
	// Independent tabs can request different IDs while opening the same feature.
	var wg sync.WaitGroup
	var got [8]DesignThread
	for i := range got {
		wg.Go(func() {
			thread, err := open("alice", fmt.Sprintf("thread_%d", i))
			if err != nil {
				t.Error(err)
			}
			got[i] = thread
		})
	}
	wg.Wait()
	first := got[0]
	for _, thread := range got {
		if thread.ID == "" || thread.Title != f.Title || thread.FeatureID != f.ID || thread != first {
			t.Fatal("different threads returned for one feature", got)
		}
	}
	room, err := s.DesignThreadRoom(ctx, project, first.ID, -1)
	if err != nil || room.Revision != 1 || room.FeatureID != f.ID {
		t.Fatal("duplicate opens changed the room", room, err)
	}
	if _, err := s.CreateOwnedDesignThread(ctx, "default", "alice", DesignThread{ID: "wrong_project", FeatureID: f.ID}); !errors.Is(err, ErrNotFound) {
		t.Fatal("cross-project feature opened", err)
	}
	if _, err := open("bob", first.ID); !errors.Is(err, ErrNotFound) {
		t.Fatal("cross-user ID reuse", err)
	}
	if err := s.RenameDesignThread(ctx, project, first.ID, first.Title, "Private notes"); err != nil {
		t.Fatal(err)
	}
	if err := s.ChangeOwnedDesignThreadState(ctx, project, "alice", first.ID, "archived", 2); err != nil {
		t.Fatal(err)
	}
	archived, err := open("alice", "retry")
	if err != nil || archived.ID != first.ID || archived.Title != "Private notes" || !archived.Archived {
		t.Fatal("retry overwrote rename or archive", archived, err)
	}
	bob, err := open("bob", "bob_thread")
	if err != nil || bob.ID != "bob_thread" || bob.Title != f.Title || bob.Archived {
		t.Fatal(bob, err)
	}
	index, err := s.DesignThreadIndex(ctx, project, "bob", false)
	if err != nil || len(index.Items) != 2 || index.Items[1].DesignThread != bob {
		t.Fatal(index, err)
	}
	audit, err := s.DesignThreadIndex(ctx, project, "operator", true)
	if err != nil || len(audit.Items) != 3 || audit.Items[1].DesignThread != archived || audit.Items[2].DesignThread != bob {
		t.Fatal(audit, err)
	}
	if err := s.ChangeOwnedDesignThreadState(ctx, project, "alice", first.ID, "deleted", 4); err != nil {
		t.Fatal(err)
	}
	if _, err := open("alice", first.ID); !errors.Is(err, ErrNotFound) {
		t.Fatal("deleted ID restored", err)
	}
	fresh, err := open("alice", "fresh")
	if err != nil || fresh.ID != "fresh" || fresh.FeatureID != f.ID || fresh.Title != f.Title || fresh.Archived {
		t.Fatal("unable to start after deletion", fresh, err)
	}
}

package store

import (
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"agent-workbench/internal/shared"
)

// Older conversations can still reference proposals generated in a named thread.
func seedLegacyDesignTicket(t *testing.T, s *Store, project, thread string, revision int, ticket DesignTicket) {
	t.Helper()
	ctx := t.Context()
	err := s.changeDesignView(ctx, project, revision, func(tx *sql.Tx, next int) error {
		if err := insertDesignTicket(ctx, tx, project, thread, ticket); err != nil {
			return err
		}
		return insertDesignExchange(ctx, tx, project, thread, "", shared.DesignExchange{BaseRevision: revision, Revision: next, Author: "alex", Question: "Suggest tasks", Reply: ticket.Title, SuggestedTasks: []string{ticket.ID}})
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestDesignThreads(t *testing.T) {
	t.Parallel()
	s := openStore(t, filepath.Join(t.TempDir(), "threads.db"))
	testDesignThreads(t, s)
}

func testDesignThreads(t *testing.T, s *Store) {
	t.Run("private main", func(t *testing.T) { testPrivateDesignMain(t, s) })
	t.Run("feature discussion", func(t *testing.T) { testFeatureDesignThreads(t, s) })
	ctx := t.Context()
	const project = "prj_branchtest"
	if err := s.CreateProject(ctx, shared.Project{ID: project, Name: "Ideas"}, "thread-project"); err != nil {
		t.Fatal(err)
	}
	send := func(thread, question string, base int) int {
		t.Helper()
		result, err := s.SaveDesignViewTurn(ctx, project, base, "alex", question, shared.DesignReply{Brief: question, Proposal: "Discuss " + question}, false, "", nil, thread)
		if err != nil {
			t.Fatal(err)
		}
		return result.Revision
	}
	create := func(id, parent string, rev int) {
		t.Helper()
		thread := DesignThread{ID: id, Title: id, Parent: parent, Fork: rev}
		if err := s.CreateDesignThread(ctx, project, thread); err != nil {
			t.Fatal(err)
		}
		if err := s.CreateDesignThread(ctx, project, thread); err != nil {
			t.Fatal("retry", err)
		}
	}
	room := func(thread, brief string, count int) DesignRoom {
		t.Helper()
		r, err := s.DesignThreadRoom(ctx, project, thread, -1)
		if err != nil || len(r.Turns) != count || r.Brief != brief {
			t.Fatalf("thread %q got %+v, %v", thread, r, err)
		}
		return r
	}
	first := send("", "first idea", 0)
	second := send("", "later decision", first)
	create("fresh", "", 0)
	fresh := room("fresh", "", 0)
	if !fresh.MainHasContent {
		t.Fatal("a fresh thread hid the main conversation archive action")
	}
	if fresh.Revision != second+1 {
		t.Fatal("duplicate thread creation", fresh.Revision)
	}
	create("fork", "", first)
	branch := room("fork", "first idea", 1)
	forkReply := send("fork", "explore an alternative", branch.Revision)
	send("fresh", "independent idea", branch.Revision)
	room("", "later decision", 2)
	room("fresh", "independent idea", 1)
	create("nested", "fork", forkReply)
	nested := room("nested", "explore an alternative", 2)
	if nested.Turns[0].Question != "first idea" {
		t.Fatal(nested.Turns)
	}
	if err := s.CreateDesignThread(ctx, project, DesignThread{ID: "bad", Title: "bad", Parent: "fork", Fork: second}); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("forked from an unrelated turn", err)
	}
	seedLegacyDesignTicket(t, s, project, "fork", nested.Revision, DesignTicket{ID: "suggest_legacy", Title: "Check idea", Description: "Test it"})
	r := room("fork", "explore an alternative", 3)
	id := r.Turns[2].SuggestedTasks[0]
	if got, err := s.ThreadTickets(ctx, project, "nested", r.Revision+1); err != nil || len(got) != 0 {
		t.Fatal("later ticket appeared in fork", got, err)
	}
	create("with_task", "fork", r.Revision)
	comment := DesignTicketComment{ID: "comment_one", Author: "alex", Text: "Evaluate the alternative"}
	if err := s.CommentDesignTicket(ctx, project, id, comment, "with_task"); err != nil {
		t.Fatal(err)
	}
	r = room("with_task", "explore an alternative", 4)
	if r.Turns[3].ReplyToTask == nil || r.Turns[3].ReplyToTask.ID != id {
		t.Fatal(r.Turns)
	}
	if got, err := s.ThreadTickets(ctx, project, "fork", r.Revision+1); err != nil || len(got) != 1 || len(got[0].Comments) != 0 {
		t.Fatal("fork reply leaked into parent", got, err)
	}
	if err := s.CommentDesignTicket(ctx, project, id, comment, "fresh"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("comment in unrelated thread", err)
	}
	page, err := s.ThreadDiscussion(ctx, project, "nested", forkReply)
	if err != nil || len(page) != 1 || page[0].Revision != first {
		t.Fatal(page, err)
	}
	auto := DesignThread{ID: "unnamed"}
	if err := s.CreateDesignThread(ctx, project, auto); err != nil {
		t.Fatal(err)
	}
	checkTitle := func(want string) {
		t.Helper()
		list, err := s.DesignThreads(ctx, project)
		if err != nil {
			t.Fatal(err)
		}
		for _, thread := range list {
			if thread.ID == auto.ID {
				if thread.Title != want {
					t.Fatalf("title = %q, want %q", thread.Title, want)
				}
				return
			}
		}
		t.Fatal("missing thread")
	}
	checkTitle("New thread")
	if _, err := s.PostDesignComment(ctx, project, "alex", "Explore\n alternative delivery", auto.ID); err != nil {
		t.Fatal(err)
	}
	checkTitle("Explore alternative delivery")
	if err := s.RenameDesignThread(ctx, project, auto.ID, "Explore alternative delivery", "Delivery options"); err != nil {
		t.Fatal(err)
	}
	if err := s.RenameDesignThread(ctx, project, auto.ID, "Explore alternative delivery", "Delivery options"); err != nil {
		t.Fatal("rename retry", err)
	}
	if err := s.RenameDesignThread(ctx, project, auto.ID, "Explore alternative delivery", "Stale title"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("stale rename", err)
	}
	if err := s.CreateDesignThread(ctx, project, auto); err != nil {
		t.Fatal("creation retry after rename", err)
	}
	if _, err := s.PostDesignComment(ctx, project, "alex", "Second message", auto.ID); err != nil {
		t.Fatal(err)
	}
	checkTitle("Delivery options")

	// Issue a ticket before deleting its source. The work item and design plan
	// remain accessible even when the source discussion has gone away.
	work, err := s.CreateDesignTicket(ctx, project, id, "alex", time.Now(), nil)
	if err != nil {
		t.Fatal(err)
	}
	rev := func() int {
		t.Helper()
		snapshot, err := s.DesignRoom(ctx, project, -1)
		if err != nil {
			t.Fatal(err)
		}
		return snapshot.Revision
	}
	change := func(thread, state string) {
		t.Helper()
		if err := s.ChangeDesignThreadState(ctx, project, thread, state, rev()); err != nil {
			t.Fatal(thread, state, err)
		}
	}
	findThread := func(id string) *DesignThread {
		t.Helper()
		threads, err := s.DesignThreads(ctx, project)
		if err != nil {
			t.Fatal(err)
		}
		for _, thread := range threads {
			if thread.ID == id {
				return &thread
			}
		}
		return nil
	}
	base := rev()
	change("fork", "archived")
	if got := findThread("fork"); got == nil || !got.Archived {
		t.Fatal("missing archived thread", got)
	}
	room("fork", "explore an alternative", 3)
	room("nested", "explore an alternative", 2)
	if err := s.ChangeDesignThreadState(ctx, project, "fork", "deleted", base); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("stale deletion", err)
	}
	change("fork", "active")
	if got := findThread("fork"); got == nil || got.Archived {
		t.Fatal("restore", got)
	}
	send("fork", "private messages after the last fork", rev())
	change("fork", "deleted")
	if findThread("fork") != nil {
		t.Fatal("deleted thread still listed")
	}
	if _, err := s.DesignThreadRoom(ctx, project, "fork", -1); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("deleted thread opened", err)
	}
	if _, err := s.PostDesignComment(ctx, project, "alex", "late message", "fork"); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("post to deleted thread", err)
	}
	if err := s.CreateDesignThread(ctx, project, DesignThread{ID: "fork", Title: "fork", Fork: first}); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("recreated deleted thread", err)
	}
	if err := s.CreateDesignThread(ctx, project, DesignThread{ID: "newFork", Parent: "fork", Fork: first}); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("new fork from deleted parent", err)
	}
	if err := s.ChangeDesignThreadState(ctx, project, "fork", "active", rev()); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("restored deleted thread", err)
	}
	if page, err := s.ThreadDiscussion(ctx, project, "fork", rev()+1); err != nil || len(page) != 0 {
		t.Fatal("read deleted history", page, err)
	}
	room("nested", "explore an alternative", 2)
	room("with_task", "explore an alternative", 4)
	card, err := s.BoardItem(ctx, project, work)
	if err != nil || card.DesignTicketID != id || !card.DesignThreadDeleted {
		t.Fatal("ticket lost its design source", card, err)
	}

	if _, err := s.SaveDesignReport(ctx, project, 0, "# Shared decision"); err != nil {
		t.Fatal(err)
	}
	create("main-fork", "", first)
	drawID, err := s.SaveDesignView(ctx, project, rev(), "", "Service boundary", "flowchart LR\nA --> B")
	if err != nil {
		t.Fatal(err)
	}
	base = rev()
	change("", "archived")
	empty := room("", "", 0)
	if empty.MainGeneration != base+1 || empty.Report != "# Shared decision" || len(empty.Diagrams) != 1 || empty.Diagrams[0].ID != drawID {
		t.Fatal("reset main", empty)
	}
	if _, err := s.SaveDesignViewTurn(ctx, project, base, "alex", "late old main reply", shared.DesignReply{Brief: "old"}, false, "", nil, ""); !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("main accepted a reply from before the archive", err)
	}
	// A surviving grandchild still reads main through its deleted parent.
	room("nested", "explore an alternative", 2)
	threads, err := s.DesignThreads(ctx, project)
	if err != nil {
		t.Fatal(err)
	}
	var saved string
	for _, thread := range threads {
		if thread.Archived && thread.Title == "first idea" {
			saved = thread.ID
		}
	}
	// A creation retry still matches the payload used before the main reset.
	create("main-fork", "", first)
	if rev() != base+1 {
		t.Fatal("creation retry changed the revision")
	}
	if saved == "" {
		t.Fatal("archived main missing")
	}
	if room(saved, "later decision", 2).MainHasContent {
		t.Fatal("archived history counted as content in the new main conversation")
	}
	change(saved, "active")
	send("", "new main history", rev())
	room(saved, "later decision", 2)
	change("", "deleted")
	room("", "", 0)
	room("nested", "explore an alternative", 2)

}

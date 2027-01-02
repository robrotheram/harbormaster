//go:build integration

package store

import (
	"context"
	"database/sql"
	"errors"
	"net/url"
	"os"
	"slices"
	"testing"
	"time"

	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/shared"
)

// Each execution owns a schema, never the operator's existing tables. CI sets
// TEST_DATABASE_URL to an ephemeral PostgreSQL service; ordinary tests use SQLite.
func TestPostgresMetadataContract(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Fatal("set TEST_DATABASE_URL to exercise PostgreSQL persistence")
	}
	u, err := url.Parse(dsn)
	if err != nil || (u.Scheme != "postgres" && u.Scheme != "postgresql") {
		t.Fatal("TEST_DATABASE_URL must be a PostgreSQL URL")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	admin, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal("open PostgreSQL test connection:", err)
	}
	defer admin.Close()
	schema := shared.NewID("test_")
	if _, err = admin.ExecContext(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal("create isolated test schema:", err)
	}
	defer func() {
		cleanup, stop := context.WithTimeout(context.Background(), 10*time.Second)
		defer stop()
		if _, err := admin.ExecContext(cleanup, "DROP SCHEMA "+schema+" CASCADE"); err != nil {
			t.Error("remove isolated test schema:", err)
		}
	}()
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	t.Setenv("POSTGRES_MAX_OPEN_CONNS", "3")
	s, err := Open(ctx, u.String())
	if err != nil {
		t.Fatal("migrate PostgreSQL metadata:", err)
	}
	defer func() {
		if s != nil {
			s.DB.Close()
		}
	}()
	if got := s.DB.Stats().MaxOpenConnections; got != 3 {
		t.Fatalf("open connection limit = %d, want 3", got)
	}
	// Reserve one connection while the contract exercises the rest of the pool.
	held, err := s.DB.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer held.Close()
	var count, version int
	if err := s.DB.QueryRowContext(ctx, `SELECT count(*), max(version) FROM schema_migrations`).Scan(&count, &version); err != nil || count != len(s.migrationSteps()) || version != count {
		t.Fatal("PostgreSQL migration count and version", count, version, err)
	}
	t.Run("Matrix links", func(t *testing.T) {
		link := MatrixLink{Owner: "owner", Human: "alice", Bot: "@bot:test", Sender: "@alice:test", Binding: "binding"}
		if ok, err := s.StartMatrixLink(ctx, link, "code", 100); err != nil || !ok {
			t.Fatal(ok, err)
		}
		if ok, err := s.ConfirmMatrixLink(ctx, link.Bot, link.Sender, "!room:test", "code", 90); err != nil || !ok {
			t.Fatal(ok, err)
		}
		if ok, err := s.StartMatrixLink(ctx, link, "other", 100); err != nil || ok {
			t.Fatal(ok, err)
		}
		if err := s.CancelMatrixLink(ctx, link.Owner, link.Bot); err != nil {
			t.Fatal(err)
		}
		if actor, err := s.MatrixActor(ctx, link.Bot, link.Sender, "!room:test"); err != nil || actor.Owner != link.Owner {
			t.Fatal(actor, err)
		}
		if err := s.UnlinkMatrix(ctx, link.Owner, link.Bot, link.Binding); err != nil {
			t.Fatal(err)
		}
		if ok, err := s.SaveMatrixSettings(ctx, MatrixConfig{}, MatrixConfig{Bot: link.Bot}); err != nil || !ok {
			t.Fatal("configure Matrix", err)
		}
		if ok, err := s.ApproveMatrixChat(ctx, link, "!room:test", 1); err != nil || !ok {
			t.Fatal("approve chat", err)
		}
		if ok, err := s.ApproveMatrixChat(ctx, link, "!other:test", 1); err != nil || ok {
			t.Fatal("replaced active chat", err)
		}
		if ok, err := s.SaveMatrixSettings(ctx, MatrixConfig{Revision: 1, Bot: link.Bot}, MatrixConfig{}); err != nil || !ok {
			t.Fatal("clear Matrix", err)
		}
	})
	t.Run("feature links", func(t *testing.T) { testFeatureStore(t, s) })
	t.Run("build spaces", func(t *testing.T) { testBuildSpaces(t, s) })
	t.Run("workspace admission", func(t *testing.T) { testWorkspaceAdmission(t, s, u.String()) })
	t.Run("design thread forks", func(t *testing.T) { testDesignThreads(t, s) })
	t.Run("task observations", func(t *testing.T) { testObservedTasks(t, s) })
	t.Run("metadata limits", func(t *testing.T) { testWorkerMetadataAdmission(t, s) })

	now := time.Now().UTC()
	project := shared.Project{ID: "project_test", Name: "Test project", CreatedAt: now}
	if err = s.CreateProject(ctx, project, "create-project"); err != nil {
		t.Fatal(err)
	}
	t.Run("project file identity", func(t *testing.T) {
		first := ProjectFile{Path: "docs/Recovery.md", Name: "Recovery.md", Version: "pf_original"}
		if err := s.SaveProjectFile(ctx, project.ID, "alice", "original", "digest", "", "", "", &first); err != nil {
			t.Fatal(err)
		}
		second := ProjectFile{Path: first.Path, Name: first.Name, Version: "pf_updated"}
		if err := s.SaveProjectFile(ctx, project.ID, "bob", "update", "digest2", first.Version, "", "", &second); err != nil {
			t.Fatal(err)
		}
		files, err := s.ProjectFileTree(ctx, project.ID, "", 10)
		if err != nil || len(files) != 1 || files[0].FileID == "" || files[0].FileID != first.FileID || files[0].Version != second.Version {
			t.Fatal(files, err)
		}
	})
	t.Run("shared design revision", func(t *testing.T) {
		if changed, err := s.SaveDesignRoom(ctx, project.ID, 0, []byte("[]")); err != nil || !changed {
			t.Fatal(changed, err)
		}
		if changed, err := s.SaveDesignRoom(ctx, project.ID, 0, []byte("[]")); err != nil || changed {
			t.Fatal(changed, err)
		}
		if err := s.RecordDesignHandoff(ctx, project.ID, 1, "work_design", "user_alice"); err != nil {
			t.Fatal(err)
		}
		if revision, err := s.SaveDesignReport(ctx, project.ID, 0, "# Plan"); err != nil || revision != 2 {
			t.Fatal(revision, err)
		}
		if _, err := s.SaveDesignReport(ctx, project.ID, 0, "stale"); !errors.Is(err, sql.ErrNoRows) {
			t.Fatal(err)
		}
		room, err := s.DesignRoom(ctx, project.ID, -1)
		if err != nil || room.Revision != 2 || room.Report != "# Plan" || room.WorkID != "work_design" {
			t.Fatal(room, err)
		}
		// Keep sketch edits made during inference, but reject a competing reply.
		reply := shared.DesignReply{Proposal: "Use a queue.", Brief: "Queue visit reports.", Diagram: &shared.DesignDiagram{
			Title: "Report queue", Nodes: []shared.DesignNode{{ID: "queue", Kind: "store", Label: "Visit reports"}},
		}}
		turn, err := s.SaveDesignTurn(ctx, project.ID, 1, "alice", "How do reports sync?", reply, true)
		if err != nil || turn.Revision != 3 || turn.BaseRevision != 1 {
			t.Fatal(turn, err)
		}
		if _, err = s.SaveDesignTurn(ctx, project.ID, 1, "bob", "Competing turn", reply, true); !errors.Is(err, sql.ErrNoRows) {
			t.Fatal("stale reply", err)
		}
		room, err = s.DesignRoom(ctx, project.ID, -1)
		if err != nil || room.Revision != 3 || room.Report != "# Plan" || len(room.Turns) != 1 || room.Brief != reply.Brief || room.Turns[0].Board.Status != "applied" {
			t.Fatal(room, err)
		}
		if room.Architecture != nil || !slices.Equal(room.Turns[0].Board.Elements, []string{"queue"}) {
			t.Fatal(room)
		}
		if _, err = s.ApplyDesignDiagram(ctx, project.ID, 3, nil); !errors.Is(err, sql.ErrNoRows) {
			t.Fatal("duplicate edit", err)
		}
		label := shared.BoardLabelPoint{BoardPoint: shared.BoardPoint{X: .8, Y: .3, Paper: true}, FromCorner: true}
		note := shared.BoardNote{LabelPoint: &label, ID: "note_review", Text: "Keep this queue", Author: "alice", Point: shared.BoardPoint{X: .2, Y: .7, Anchor: "queue"}}
		if ok, err := s.SaveDesignNote(ctx, project.ID, note.Author, shared.BoardNoteEdit{ID: note.ID, Point: &note.Point, LabelPoint: &label, Text: &note.Text}); err != nil || !ok {
			t.Fatal(ok, err)
		}
		notes, err := s.DesignNotes(ctx, project.ID)
		if err != nil || len(notes) != 1 || notes[0].Version != 1 || notes[0].Color != defaultNoteColor || notes[0].Point != note.Point || notes[0].LabelPoint == nil || *notes[0].LabelPoint != label {
			t.Fatal(notes, err)
		}
		color := "#63abde"
		tip := shared.BoardPoint{X: .4, Y: .5, Anchor: "worker"}
		if ok, err := s.SaveDesignNote(ctx, project.ID, "bob", shared.BoardNoteEdit{ID: note.ID, Version: 1, Point: &tip, Color: &color}); err != nil || !ok {
			t.Fatal(ok, err)
		}
		notes, err = s.DesignNotes(ctx, project.ID)
		if err != nil || len(notes) != 1 || notes[0].Version != 2 || notes[0].Color != color || notes[0].Point != tip || notes[0].LabelPoint == nil || *notes[0].LabelPoint != label || notes[0].Text != note.Text {
			t.Fatal(notes, err)
		}
		source := "sequenceDiagram\nTeam->>Worker: Discuss the queue"
		sourceReply := shared.DesignReply{Proposal: "Sketched the discussion.", Brief: reply.Brief, Source: &source}
		if _, err = s.SaveDesignTurn(ctx, project.ID, 3, "alice", "Show the interaction", sourceReply, true); err != nil {
			t.Fatal(err)
		}
		comment, err := s.PostDesignComment(ctx, project.ID, "bob", "Use this design.", "")
		if err != nil || comment.Revision != 5 {
			t.Fatal(comment, err)
		}
		if _, err = s.SaveDesignTurn(ctx, project.ID, 4, "alice", "Stale change", sourceReply, true); !errors.Is(err, sql.ErrNoRows) {
			t.Fatal("stale source reply", err)
		}
		room, err = s.DesignRoom(ctx, project.ID, -1)
		if err != nil || room.Revision != comment.Revision || MermaidSource(room.Elements) != source || room.Report != "# Plan" || len(room.Turns) != 3 || room.Turns[2].Question != comment.Question {
			t.Fatal(room, err)
		}
		seedLegacyDesignTicket(t, s, project.ID, "", room.Revision, DesignTicket{ID: "suggest_legacy", Title: "Persist an event", Description: "Restore the event after a restart."})
		tickets, err := s.DesignTickets(ctx, project.ID)
		if err != nil || len(tickets) != 1 {
			t.Fatal(tickets, err)
		}
		review := DesignTicket{ID: "suggest_review", Author: "alice", Title: "Recover the checkpoint", Description: "Verify recovery", Section: "Recovery"}
		if err := s.SaveDesignProposal(ctx, project.ID, review); err != nil {
			t.Fatal(err)
		}
		c := DesignTicketComment{ID: "comment_one", Author: "bob", Text: "Time a restore"}
		if err := s.CommentDesignTicket(ctx, project.ID, review.ID, c, ""); err != nil {
			t.Fatal(err)
		}
		discussion, err := s.DesignDiscussion(ctx, project.ID, room.Revision+10)
		if err != nil || len(discussion) != 5 || len(discussion[3].SuggestedTasks) != 1 || discussion[3].SuggestedTasks[0] != tickets[0].ID || discussion[4].ReplyToTask == nil || discussion[4].ReplyToTask.ID != review.ID || discussion[4].Question != c.Text {
			t.Fatal(discussion, err)
		}
		if _, err = s.SaveDesignTurn(ctx, project.ID, discussion[4].Revision-1, "alice", "Continue", shared.DesignReply{Proposal: "Stale reply"}, false); !errors.Is(err, sql.ErrNoRows) {
			t.Fatal("accepted a reply based on history before the task comment", err)
		}
		review.Version = 1
		review.Description = "Time the restore after restarting"
		if err := s.SaveDesignProposal(ctx, project.ID, review); err != nil {
			t.Fatal(err)
		}
		reviewed, err := s.DesignTickets(ctx, project.ID)
		if err != nil || len(reviewed) != 2 || len(reviewed[1].Comments) != 1 || reviewed[1].Comments[0] != c || reviewed[1].Version != 2 {
			t.Fatal(reviewed, err)
		}
		type promotion struct {
			id  string
			err error
		}
		results := make(chan promotion, 2)
		for _, actor := range []string{"alice", "bob"} {
			go func() {
				id, err := s.CreateDesignTicket(ctx, project.ID, tickets[0].ID, actor, now, nil)
				results <- promotion{id, err}
			}()
		}
		first, second := <-results, <-results
		if first.err != nil || second.err != nil || first.id == "" || first.id != second.id {
			t.Fatal("concurrent ticket creation", first, second)
		}

	})

	t.Run("named design diagram", func(t *testing.T) {
		room, err := s.DesignRoom(ctx, project.ID, -1)
		if err != nil {
			t.Fatal(err)
		}
		id, err := s.SaveDesignView(ctx, project.ID, room.Revision, "", "Failure recovery", "")
		if err != nil {
			t.Fatal(err)
		}
		const source = "stateDiagram-v2\n  Retry --> Ready"
		if _, err = s.SaveDesignView(ctx, project.ID, room.Revision+1, id, "", source); err != nil {
			t.Fatal(err)
		}
		note := shared.BoardNoteEdit{DiagramID: id, ID: "note_recovery", Point: &shared.BoardPoint{X: 0.5, Y: 0.5}}
		text := "Test recovery"
		note.Text = &text
		if ok, err := s.SaveDesignNote(ctx, project.ID, "alice", note); err != nil || !ok {
			t.Fatal(ok, err)
		}
		after, err := s.DesignRoom(ctx, project.ID, -1)
		if err != nil || len(after.Diagrams) != 1 || after.Diagrams[0].Source != source || string(room.Elements) != string(after.Elements) {
			t.Fatal(after, err)
		}
		if err := s.DeleteDesignView(ctx, project.ID, room.Revision, id); !errors.Is(err, sql.ErrNoRows) {
			t.Fatal("stale delete", err)
		}
		if err := s.DeleteDesignView(ctx, project.ID, after.Revision, id); err != nil {
			t.Fatal(err)
		}
		if ok, err := s.SaveDesignNote(ctx, project.ID, "alice", note); err != nil || ok {
			t.Fatal("created note for deleted diagram", ok, err)
		}
		notes, err := s.DesignNotes(ctx, project.ID)
		if err != nil {
			t.Fatal(err)
		}
		for _, n := range notes {
			if n.DiagramID == id {
				t.Fatal("orphaned note", n.ID)
			}
		}
	})

	w := shared.Workspace{ID: "ws_test", ProjectID: project.ID, HomeID: "home_test", AgentKind: "codex", State: "STOPPED", CreatedAt: now, UpdatedAt: now}
	if err = s.Create(ctx, w, "create-workspace"); err != nil {
		t.Fatal(err)
	}
	if got, err := s.ByProjectKey(ctx, project.ID, "create-workspace"); err != nil || got.ID != w.ID {
		t.Fatal("project-scoped creation key did not round-trip", err)
	}
	forged := w
	forged.ProjectID = "default"
	if err = s.Save(ctx, forged); !errors.Is(err, ErrOwnership) {
		t.Fatal("workspace ownership mutation accepted", err)
	}

	historyPage := shared.HistoryPage{HighWatermark: 1, Records: []shared.HistoryRecord{
		{ID: "hist_test", Seq: 1, EpisodeID: "task_history", SchemaVersion: 1, Kind: "tool.call", ToolServer: "test-mcp"},
	}}
	if ok, err := s.AppendHistoryCache(ctx, w, 0, historyPage, now); err != nil || !ok {
		t.Fatal("append history", ok, err)
	}
	if page, _, err := s.CachedHistory(ctx, w.ID, HistoryFilter{Before: 2, Descending: true}); err != nil || len(page.Records) != 1 {
		t.Fatal("read cached history", page, err)
	}
	if items, _, err := s.ProjectAudit(ctx, project.ID, "", w.ID, "tool.call", 0); err != nil || len(items) != 1 || items[0].Record.ToolServer != "test-mcp" {
		t.Fatal("read project audit", items, err)
	}

	profile, err := s.ConnectionProfile(ctx, "github")
	if err != nil {
		t.Fatal(err)
	}
	expected := profile.Revision
	profile.Name = "Edited in PostgreSQL"
	profile.Revision++
	if err = s.SaveConnectionProfile(ctx, profile, expected); err != nil {
		t.Fatal(err)
	}
	if err = s.SaveConnectionProfile(ctx, profile, expected); !errors.Is(err, ErrProfileConflict) {
		t.Fatal("stale profile revision accepted", err)
	}

	w.ConnectionProfileIDs = []string{"custom", "github"}
	profiles, err := s.ConnectionProfilesByID(ctx, w.ConnectionProfileIDs)
	if err != nil || len(profiles) != 2 || profiles[0].ID != "custom" || profiles[1].Revision != profile.Revision {
		t.Fatal("read linked profiles", profiles, err)
	}
	w.ConnectionProfileRevisions = map[string]int{"custom": profiles[0].Revision, "github": profile.Revision}
	w.Connections = &profiles[0].Policy
	if err := s.Save(ctx, w); err != nil {
		t.Fatal("persist linked profiles", err)
	}
	if err := s.DeleteConnectionProfile(ctx, "github", profile.Revision); !errors.Is(err, ErrProfileInUse) {
		t.Fatal("deleted linked profile", err)
	}

	repo := orchestration.Repository{DB: s.DB}
	schedule := shared.Schedule{ID: "schedule_test", ProjectID: project.ID, WorkspaceID: w.ID, Name: "Test schedule", Provider: "codex", InstructionPath: "task.md", RunAt: now, NextRunAt: now, CreatedAt: now, Enabled: true}
	if _, created, err := repo.CreateSchedule(ctx, schedule, "create-schedule"); err != nil || !created {
		t.Fatal("schedule creation failed", err)
	}
	first, err := repo.Enqueue(ctx, schedule, "occurrence-1", now)
	if err != nil {
		t.Fatal(err)
	}
	second, err := repo.Enqueue(ctx, schedule, "occurrence-1", now.Add(time.Second))
	if err != nil || first.ID != second.ID || !first.CreatedAt.Equal(second.CreatedAt) {
		t.Fatal("occurrence retry changed durable identity", err)
	}
	if err := repo.DeliverDue(ctx, schedule.ID, now); err != nil {
		t.Fatal("transactional PostgreSQL delivery failed", err)
	}
	if err := repo.DeliverDue(ctx, schedule.ID, now.Add(time.Second)); err != nil {
		t.Fatal("due delivery retry failed", err)
	}
	if got, err := repo.Schedule(ctx, schedule.ID); err != nil || got.Enabled {
		t.Fatal("one-off schedule was not advanced atomically", err)
	}
	if runs, err := repo.Runs(ctx, project.ID); err != nil || len(runs) != 2 {
		t.Fatal("PostgreSQL due delivery duplicated or lost an occurrence", err)
	}

	if err = s.DB.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(ctx, u.String())
	if err != nil {
		t.Fatal("reopen PostgreSQL metadata:", err)
	}
	if got, err := s.ConnectionProfile(ctx, profile.ID); err != nil || got.Name != profile.Name || got.Revision != profile.Revision {
		t.Fatal("startup replaced edited profile", err)
	}
	if got, err := s.Workspace(ctx, w.ID); err != nil || got.HomeID != w.HomeID || got.ProjectID != project.ID {
		t.Fatal("workspace ownership did not survive reopen", err)
	} else if !slices.Equal(got.ConnectionProfileIDs, w.ConnectionProfileIDs) || got.ConnectionProfileRevisions["github"] != profile.Revision {
		t.Fatal("linked profiles did not survive reopen", got)
	}
}

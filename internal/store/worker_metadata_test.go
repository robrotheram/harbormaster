package store

import (
	"encoding/json"
	"path/filepath"
	"testing"
	"time"

	"agent-workbench/internal/shared"
)

func TestWorkerMetadataAdmission(t *testing.T) {
	s, err := Open(t.Context(), filepath.Join(t.TempDir(), "metadata.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer s.DB.Close()
	testWorkerMetadataAdmission(t, s)
}

func testWorkerMetadataAdmission(t *testing.T, s *Store) {
	prior := s.MetadataLimits
	defer func() { s.MetadataLimits = prior }()
	s.MetadataLimits.History.Rows = 1
	s.MetadataLimits.Tasks.Rows = 1
	ctx := t.Context()
	ws := shared.Workspace{ID: "ws_quota_history", ProjectID: "default", HomeID: "home_quota", AgentKind: "codex"}
	if err := s.Create(ctx, ws, "quota-workspace"); err != nil {
		t.Fatal(err)
	}
	record := shared.HistoryRecord{Seq: 1, ID: "a", EpisodeID: "e", Content: "☃"}
	next := record
	next.Seq = 2
	page := shared.HistoryPage{HighWatermark: 2, BytesUsed: 1, Records: []shared.HistoryRecord{record, next}}
	errs := make(chan error, 2)
	for range 2 {
		go func() { _, err := s.AppendHistoryCache(ctx, ws, 0, page, time.Now()); errs <- err }()
	}
	for range 2 {
		if err := <-errs; err != nil {
			t.Fatal(err)
		}
	}
	st, err := s.HistoryCacheState(ctx, ws.ID)
	if err != nil || st.Cursor != 1 || !st.QuotaBlocked || !st.CaptureLimited {
		t.Fatal(st, err)
	}
	var rows, size int
	body, _ := json.Marshal(record)
	if err = s.DB.QueryRowContext(ctx, `SELECT row_count,byte_count FROM worker_metadata_usage WHERE workspace_id=$1 AND dataset='history'`, ws.ID).Scan(&rows, &size); err != nil || rows != 1 || size != len(body) {
		t.Fatal(rows, size, err)
	}
	if _, err = s.DB.ExecContext(ctx, `DELETE FROM history_cache WHERE workspace_id=$1`, ws.ID); err != nil {
		t.Fatal(err)
	}
	st, err = s.HistoryCacheState(ctx, ws.ID)
	if err != nil || st.QuotaBlocked {
		t.Fatal(st, err)
	}
	if ok, err := s.AppendHistoryCache(ctx, ws, 1, shared.HistoryPage{Records: []shared.HistoryRecord{next}, HighWatermark: 2}, time.Now()); err != nil || !ok {
		t.Fatal(ok, err)
	}
	task := shared.Task{ID: "quota_1", WorkspaceID: ws.ID, State: "queued"}
	second := task
	second.ID = "quota_2"
	if err = s.SaveObservedTasks(ctx, ws.ID, []shared.Task{task, second}); err != nil {
		t.Fatal(err)
	}
	if err = s.DB.QueryRowContext(ctx, `SELECT count(*) FROM task_metadata WHERE workspace_id=$1`, ws.ID).Scan(&rows); err != nil || rows != 1 {
		t.Fatal(rows, err)
	}
	if err = s.SaveTask(ctx, task); err != nil {
		t.Fatal(err)
	}
	if err = s.SaveObservedTasks(ctx, ws.ID, []shared.Task{second}); err != nil {
		t.Fatal(err)
	}
	if err = s.DB.QueryRowContext(ctx, `SELECT count(*) FROM task_metadata WHERE workspace_id=$1`, ws.ID).Scan(&rows); err != nil || rows != 2 {
		t.Fatal(rows, err)
	}
	second.ID = "quota_other"
	second.WorkspaceID = "ws_quota_other"
	if err = s.SaveObservedTasks(ctx, second.WorkspaceID, []shared.Task{second}); err != nil {
		t.Fatal(err)
	}
}

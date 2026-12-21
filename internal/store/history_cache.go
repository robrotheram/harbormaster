package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"agent-workbench/internal/shared"
	"github.com/jackc/pgx/v5/stdlib"
)

func (s *Store) migrateHistoryCache(ctx context.Context, tx *sql.Tx) error {
	_, postgres := s.DB.Driver().(*stdlib.Driver)
	identity := "INTEGER PRIMARY KEY"
	if postgres {
		identity = "BIGSERIAL PRIMARY KEY"
	}
	for _, statement := range []string{
		`CREATE TABLE history_cache_state(workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id), cursor BIGINT NOT NULL, source_high BIGINT NOT NULL, bytes_used BIGINT NOT NULL, capture_limited BOOLEAN NOT NULL, synced_at TEXT NOT NULL)`,
		`CREATE TABLE history_cache(audit_seq ` + identity + `, project_id TEXT NOT NULL, workspace_id TEXT NOT NULL REFERENCES workspaces(id), seq BIGINT NOT NULL, episode_id TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(workspace_id,seq))`,
		`CREATE INDEX history_cache_project_audit ON history_cache(project_id,audit_seq)`,
		`CREATE INDEX history_cache_episode ON history_cache(workspace_id,episode_id,seq)`,
	} {
		if _, err := tx.ExecContext(ctx, statement); err != nil {
			return err
		}
	}
	return nil
}

type HistoryCacheState struct {
	QuotaBlocked   bool   `json:"-"`
	Cursor         int64  `json:"cached_through"`
	SourceHigh     int64  `json:"source_high_watermark"`
	BytesUsed      int64  `json:"-"`
	CaptureLimited bool   `json:"capture_limited"`
	SyncedAt       string `json:"synced_at"`
}

func (s *Store) HistoryCacheState(ctx context.Context, workspace string) (HistoryCacheState, error) {
	var state HistoryCacheState
	err := s.DB.QueryRowContext(ctx, `SELECT h.cursor,h.source_high,h.bytes_used,h.capture_limited,h.synced_at,
 COALESCE(u.blocked_bytes>0 AND (u.blocked_bytes>$4 OR u.row_count >= $2 OR u.byte_count+u.blocked_bytes>$3),FALSE)
 FROM history_cache_state h LEFT JOIN worker_metadata_usage u ON u.workspace_id=h.workspace_id AND u.dataset='history' WHERE h.workspace_id=$1`, workspace, s.MetadataLimits.History.Rows, s.MetadataLimits.History.Bytes, WorkerMetadataRecordLimit).
		Scan(&state.Cursor, &state.SourceHigh, &state.BytesUsed, &state.CaptureLimited, &state.SyncedAt, &state.QuotaBlocked)
	state.QuotaBlocked = state.QuotaBlocked && !s.MetadataLimits.ReportOnly
	state.CaptureLimited = state.CaptureLimited || state.QuotaBlocked
	return state, err
}

// AppendHistoryCache advances a worker cursor in the same transaction as its
// records. If two reconcilers read the same page, only one can advance it.
func (s *Store) AppendHistoryCache(ctx context.Context, ws shared.Workspace, after int64, page shared.HistoryPage, at time.Time) (bool, error) {
	return s.AppendHistoryPrefix(ctx, ws, after, page, at, 0)
}

func (s *Store) AppendHistoryPrefix(ctx context.Context, ws shared.Workspace, after int64, page shared.HistoryPage, at time.Time, oversized int64) (bool, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	usage, err := lockMetadataUsage(ctx, tx, ws.ID, "history")
	if err != nil {
		return false, err
	}
	cursor := after
	if _, err = tx.ExecContext(ctx, `INSERT INTO history_cache_state(workspace_id,cursor,source_high,bytes_used,capture_limited,synced_at)
		VALUES($1,0,0,0,FALSE,'') ON CONFLICT(workspace_id) DO NOTHING`, ws.ID); err != nil {
		return false, err
	}
	var current int64
	if err = tx.QueryRowContext(ctx, `SELECT cursor FROM history_cache_state WHERE workspace_id=$1`, ws.ID).Scan(&current); err != nil {
		return false, err
	}
	if current != after {
		return false, nil
	}
	for _, record := range page.Records {
		record.Purpose = ""
		body, err := json.Marshal(record)
		if err != nil {
			return false, err
		}
		size := int64(len(body))
		usage.attempted += size
		if size > WorkerMetadataRecordLimit || !usage.fits(s.MetadataLimits.History, 1, size) {
			usage.rejected++
			if !s.MetadataLimits.ReportOnly || size > WorkerMetadataRecordLimit {
				usage.blocked = size
				break
			}
		}
		usage.rows++
		usage.bytes += size
		usage.admitted += size
		cursor = record.Seq
		if _, err = tx.ExecContext(ctx, `INSERT INTO history_cache(project_id,workspace_id,seq,episode_id,kind,body) VALUES($1,$2,$3,$4,$5,$6)`,
			ws.ProjectID, ws.ID, record.Seq, record.EpisodeID, record.Kind, string(body)); err != nil {
			return false, err
		}
	}
	if oversized > 0 && usage.blocked == 0 {
		usage.rejected++
		usage.attempted += oversized
		usage.blocked = oversized
	}
	result, err := tx.ExecContext(ctx, `UPDATE history_cache_state SET cursor=$1,
		source_high=CASE WHEN source_high>$2 THEN source_high ELSE $2 END,
		bytes_used=CASE WHEN bytes_used>$3 THEN bytes_used ELSE $3 END,
		capture_limited=capture_limited OR $4,synced_at=$5 WHERE workspace_id=$6 AND cursor=$7`,
		cursor, page.HighWatermark, page.BytesUsed, page.CaptureLimited, at.UTC().Format(time.RFC3339Nano), ws.ID, after)
	if err != nil {
		return false, err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return false, err
	}
	if err = usage.save(ctx, tx, ws.ID, "history"); err != nil {
		return false, err
	}
	return usage.blocked == 0, tx.Commit()
}

type HistoryFilter struct {
	After, Before, Until int64
	Episode              string
	Descending           bool
}

func (s *Store) CachedHistory(ctx context.Context, workspace string, filter HistoryFilter) (shared.HistoryPage, HistoryCacheState, error) {
	page := shared.HistoryPage{SchemaVersion: 1, Records: []shared.HistoryRecord{}}
	state, err := s.HistoryCacheState(ctx, workspace)
	if err != nil {
		return page, state, err
	}
	page.HighWatermark, page.BytesUsed, page.CaptureLimited = state.Cursor, state.BytesUsed, state.CaptureLimited
	if filter.Until == 0 || filter.Until > state.Cursor {
		filter.Until = state.Cursor
	}
	records, err := s.readCachedRecords(ctx, workspace, filter, 21, false)
	if err != nil {
		return page, state, err
	}
	if len(records) > 20 {
		records = records[:20]
		if filter.Descending {
			page.NextBefore = records[19].Seq
		} else {
			page.NextAfter = records[19].Seq
		}
	}
	page.Records = append(page.Records, records...)
	return page, state, nil
}

func (s *Store) CachedMessages(ctx context.Context, workspace, episode string, limit int) ([]shared.HistoryRecord, error) {
	state, err := s.HistoryCacheState(ctx, workspace)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return s.readCachedRecords(ctx, workspace, HistoryFilter{Episode: episode, Until: state.Cursor}, limit, true)
}

func (s *Store) CachedRunEnded(ctx context.Context, workspace, episode string) (bool, error) {
	var ended bool
	err := s.DB.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM history_cache
		WHERE workspace_id=$1 AND episode_id=$2 AND kind IN ('run.completed','run.failed','run.cancelled'))`, workspace, episode).Scan(&ended)
	return ended, err
}

func (s *Store) readCachedRecords(ctx context.Context, workspace string, filter HistoryFilter, limit int, messagesOnly bool) ([]shared.HistoryRecord, error) {
	order := "ASC"
	if filter.Descending {
		order = "DESC"
	}
	query := `SELECT body FROM history_cache WHERE workspace_id=$1 AND seq>$2 AND seq<=$3 AND (CAST($4 AS BIGINT)=0 OR seq<$4) AND ($5='' OR episode_id=$5)`
	if messagesOnly {
		query += ` AND kind IN ('user.message','assistant.message')`
	}
	rows, err := s.DB.QueryContext(ctx, query+` ORDER BY seq `+order+` LIMIT $6`, workspace, filter.After, filter.Until, filter.Before, filter.Episode, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var records []shared.HistoryRecord
	for rows.Next() {
		var body string
		var record shared.HistoryRecord
		if err := rows.Scan(&body); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(body), &record); err != nil {
			return nil, err
		}
		records = append(records, record)
	}
	return records, rows.Err()
}

// AuditWorker identifies the source of recorded messages. The audit UI must
// not use this list to access worker files, terminals or lifecycle controls.
type AuditWorker struct {
	ID    string `json:"id"`
	Name  string `json:"name,omitempty"`
	Owner string `json:"owner_id,omitempty"`
}

// Include retired workers while the project still retains their history.
// Exclude shared-worker identities, whose episodes require per-attempt scoping.
func (s *Store) ProjectAuditWorkers(ctx context.Context, project, sharedWorker string) ([]AuditWorker, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT w.metadata FROM workspaces w
		JOIN (SELECT DISTINCT workspace_id FROM history_cache WHERE project_id=$1 AND workspace_id<>$2) h
		ON h.workspace_id=w.id ORDER BY w.id`, project, sharedWorker)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	workers := []AuditWorker{}
	for rows.Next() {
		var raw string
		var record workspaceRecord
		if err := rows.Scan(&raw); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(raw), &record); err != nil {
			return nil, err
		}
		if record.ProjectID != project {
			continue
		}
		owner := record.Owner
		switch owner {
		case shared.SubscriptionIdentity("local", "operator"):
			owner = "operator"
		case shared.ProjectCredentialOwner:
			owner = "automation"
		}
		workers = append(workers, AuditWorker{ID: record.ID, Name: record.Name, Owner: owner})
	}
	return workers, rows.Err()
}

type AuditEntry struct {
	Cursor      int64                `json:"cursor"`
	WorkspaceID string               `json:"workspace_id"`
	Record      shared.HistoryRecord `json:"record"`
}

func (s *Store) ProjectAudit(ctx context.Context, project, sharedWorker, worker, kind string, before int64) ([]AuditEntry, int64, error) {
	// Shared workers have one runtime owner. Attribute only episodes linked to
	// a work attempt by the control plane. Guest records cannot claim projects.
	taskID := "a.metadata ->> 'task_id'"
	if _, postgres := s.DB.Driver().(*stdlib.Driver); postgres {
		taskID = "CAST(a.metadata AS json) ->> 'task_id'"
	}
	rows, err := s.DB.QueryContext(ctx, `SELECT h.audit_seq,h.workspace_id,h.body,p.purpose
		FROM history_cache h LEFT JOIN history_purpose p ON p.workspace_id=h.workspace_id AND p.episode_id=h.episode_id
		WHERE ((h.project_id=$1 AND h.workspace_id<>$2) OR (h.workspace_id=$2 AND EXISTS (
			SELECT 1 FROM work_attempts a WHERE a.project_id=$1 AND a.workspace_id=h.workspace_id AND (`+taskID+`)=h.episode_id)))
		AND ($3='' OR h.workspace_id=$3) AND ($4='' OR h.kind=$4) AND (CAST($5 AS BIGINT)=0 OR h.audit_seq<$5)
		ORDER BY h.audit_seq DESC LIMIT 21`, project, sharedWorker, worker, kind, before)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := []AuditEntry{}
	for rows.Next() {
		var item AuditEntry
		var body string
		var purpose sql.NullString
		if err := rows.Scan(&item.Cursor, &item.WorkspaceID, &body, &purpose); err != nil {
			return nil, 0, err
		}
		if err := json.Unmarshal([]byte(body), &item.Record); err != nil {
			return nil, 0, err
		}
		item.Record.Purpose = purpose.String
		items = append(items, item)
	}
	var next int64
	if len(items) > 20 {
		items = items[:20]
		next = items[19].Cursor
	}
	return items, next, rows.Err()
}

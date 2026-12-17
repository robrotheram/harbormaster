// Package store persists platform metadata and the private transcript cache.
package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	"agent-workbench/internal/jsonmetadata"
	"agent-workbench/internal/shared"
	_ "github.com/jackc/pgx/v5/stdlib"
	_ "modernc.org/sqlite"
)

var ErrNotFound = sql.ErrNoRows

type Store struct {
	DB             *sql.DB
	MetadataLimits WorkerMetadataLimits
}

func Open(ctx context.Context, dsn string) (*Store, error) {
	return OpenWithMetadataLimits(ctx, dsn, DefaultWorkerMetadataLimits())
}
func OpenWithMetadataLimits(ctx context.Context, dsn string, limits WorkerMetadataLimits) (*Store, error) {
	if limits.History.Rows < 1 || limits.History.Bytes < 1 || limits.Tasks.Rows < 1 || limits.Tasks.Bytes < 1 {
		return nil, errors.New("worker metadata quotas must be positive")
	}
	driver := "sqlite"
	maxOpen := 1
	if strings.HasPrefix(dsn, "postgres://") || strings.HasPrefix(dsn, "postgresql://") {
		driver = "pgx"
		maxOpen = 25
		if raw := os.Getenv("POSTGRES_MAX_OPEN_CONNS"); raw != "" {
			n, err := strconv.Atoi(raw)
			if err != nil || n < 1 {
				return nil, fmt.Errorf("POSTGRES_MAX_OPEN_CONNS must be a positive integer")
			}
			maxOpen = n
		}
	} else if !strings.Contains(dsn, "busy_timeout") {
		sep := "?"
		if strings.Contains(dsn, "?") {
			sep = "&"
		}
		dsn += sep + "_pragma=busy_timeout(5000)"
	}
	db, e := sql.Open(driver, dsn)
	if e != nil {
		return nil, e
	}
	db.SetMaxOpenConns(maxOpen)
	if driver == "pgx" {
		db.SetMaxIdleConns(min(5, maxOpen))
		db.SetConnMaxLifetime(30 * time.Minute)
	}
	s := &Store{DB: db, MetadataLimits: limits}
	if e = db.PingContext(ctx); e != nil {
		db.Close()
		return nil, e
	}
	if e = s.migrate(ctx); e != nil {
		db.Close()
		return nil, e
	}
	if e = s.ensureDefaultProject(ctx); e != nil {
		db.Close()
		return nil, e
	}
	return s, nil
}
func (s *Store) Create(ctx context.Context, w shared.Workspace, key string) error {
	return s.CreateLimited(ctx, w, key, shared.WorkspaceLimits{})
}
func (s *Store) ByKey(ctx context.Context, key string) (shared.Workspace, error) {
	return s.workspaceMetadata(ctx, `SELECT metadata FROM workspaces WHERE create_key=$1 AND id NOT IN (SELECT id FROM deleted_resources WHERE kind='workspace')`, key)
}

type workspaceViewerKey struct{}

// WithWorkspaceViewer restricts request-scoped lookups, including indirect
// references in work, file transfers and interactive routes. System lifecycle
// operations run outside a viewer scope.
func WithWorkspaceViewer(ctx context.Context, owner string) context.Context {
	return context.WithValue(ctx, workspaceViewerKey{}, owner)
}

// AllWorkspaceOwners is for project-wide lifecycle operations after admin authorization.
func AllWorkspaceOwners(ctx context.Context) context.Context {
	return context.WithValue(ctx, workspaceViewerKey{}, struct{}{})
}

func (r workspaceRecord) visible(ctx context.Context) bool {
	viewer, scoped := ctx.Value(workspaceViewerKey{}).(string)
	return !scoped || r.Owner == "" || r.Owner == viewer
}

func (s *Store) Workspaces(ctx context.Context) ([]shared.Workspace, error) {
	records, err := jsonmetadata.Query[workspaceRecord](ctx, s.DB, `SELECT metadata FROM workspaces WHERE id NOT IN (SELECT id FROM deleted_resources WHERE kind='workspace') ORDER BY id`)
	if err != nil {
		return nil, err
	}
	workspaces := make([]shared.Workspace, 0, len(records))
	for _, record := range records {
		if record.visible(ctx) {
			workspaces = append(workspaces, record.workspace())
		}
	}
	return workspaces, nil
}
func (s *Store) Workspace(ctx context.Context, id string) (shared.Workspace, error) {
	return s.workspaceMetadata(ctx, `SELECT metadata FROM workspaces WHERE id=$1 AND id NOT IN (SELECT id FROM deleted_resources WHERE kind='workspace')`, id)
}

// Workspace defaults apply after a successful scan, including on decode errors.
func (s *Store) workspaceMetadata(ctx context.Context, query string, args ...any) (shared.Workspace, error) {
	var metadata string
	if err := s.DB.QueryRowContext(ctx, query, args...).Scan(&metadata); err != nil {
		return shared.Workspace{}, err
	}
	var record workspaceRecord
	err := json.Unmarshal([]byte(metadata), &record)
	if err == nil && !record.visible(ctx) {
		return shared.Workspace{}, ErrNotFound
	}
	return record.workspace(), err
}

type workspaceRecord struct {
	Owner string `json:"agent_owner,omitempty"`
	shared.Workspace
	Operation string `json:"quota_operation,omitempty"`
	QuotaUser string `json:"quota_user_id,omitempty"`
}

func (r workspaceRecord) workspace() shared.Workspace {
	r.Workspace.AgentOwner = r.Owner
	r.Workspace.QuotaOperation = r.Operation
	r.Workspace.QuotaUserID = r.QuotaUser
	return r.Workspace
}

func (s *Store) Save(ctx context.Context, w shared.Workspace) error { return s.saveWorkspace(ctx, w) }
func (s *Store) SaveTask(ctx context.Context, t shared.Task) error {
	b, e := json.Marshal(t)
	if e != nil {
		return e
	}
	tx, e := s.DB.BeginTx(ctx, nil)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	usage, e := lockMetadataUsage(ctx, tx, t.WorkspaceID, "tasks")
	if e != nil {
		return e
	}
	var previous string
	e = tx.QueryRowContext(ctx, `SELECT metadata FROM task_metadata WHERE id=$1 AND workspace_id=$2 AND NOT authoritative`, t.ID, t.WorkspaceID).Scan(&previous)
	if e != nil && e != sql.ErrNoRows {
		return e
	}
	result, e := tx.ExecContext(ctx, `INSERT INTO task_metadata(id,workspace_id,metadata,authoritative) VALUES($1,$2,$3,TRUE) ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata,authoritative=TRUE WHERE task_metadata.workspace_id=excluded.workspace_id`, t.ID, t.WorkspaceID, string(b))
	if e != nil {
		return e
	}
	n, e := result.RowsAffected()
	if e != nil {
		return e
	}
	if n != 1 {
		return ErrOwnership
	}
	if previous != "" {
		usage.rows--
		usage.bytes -= int64(len(previous))
		if e = usage.save(ctx, tx, t.WorkspaceID, "tasks"); e != nil {
			return e
		}
	}
	return tx.Commit()
}
func (s *Store) Tasks(ctx context.Context) ([]shared.Task, error) {
	return jsonmetadata.Query[shared.Task](ctx, s.DB, `SELECT metadata FROM task_metadata ORDER BY id`)
}

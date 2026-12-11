package store

import (
	"agent-workbench/internal/shared"
	"context"
	"database/sql"
	"encoding/json"
)

func migrateWorkspaceAdmission(ctx context.Context, tx *sql.Tx) error {
	for _, q := range []string{
		"CREATE TABLE workspace_admission_lock(id INTEGER PRIMARY KEY CHECK(id=1))",
		"INSERT INTO workspace_admission_lock VALUES(1)",
		"CREATE TABLE workspace_admission(workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),project_id TEXT NOT NULL,owner_id TEXT NOT NULL,reserved INTEGER NOT NULL,cpu DOUBLE PRECISION NOT NULL,memory_bytes BIGINT NOT NULL,operation_id TEXT NOT NULL DEFAULT '')",
		"CREATE INDEX workspace_admission_project ON workspace_admission(project_id,reserved)",
		"CREATE INDEX workspace_admission_owner ON workspace_admission(owner_id,reserved)",
	} {
		if _, err := tx.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	// Close the cursor before writing each batch on the same transaction.
	var after string
	for {
		rows, err := tx.QueryContext(ctx, "SELECT id,metadata FROM workspaces WHERE id>$1 AND NOT EXISTS(SELECT 1 FROM deleted_resources d WHERE d.kind='workspace' AND d.id=workspaces.id) ORDER BY id LIMIT 256", after)
		if err != nil {
			return err
		}
		var batch []workspaceRecord
		for rows.Next() {
			var metadata string
			if err := rows.Scan(&after, &metadata); err != nil {
				rows.Close()
				return err
			}
			var record workspaceRecord
			if err := json.Unmarshal([]byte(metadata), &record); err != nil {
				rows.Close()
				return err
			}
			record.ID = after
			batch = append(batch, record)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		if err := rows.Close(); err != nil {
			return err
		}
		for _, r := range batch {
			reserved := 0
			if r.State != "STOPPED" {
				reserved = 1
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO workspace_admission(workspace_id,project_id,owner_id,reserved,cpu,memory_bytes) VALUES($1,$2,$3,$4,$5,$6)", r.ID, r.ProjectID, r.QuotaUser, reserved, r.CPULimit, r.MemoryLimitBytes); err != nil {
				return err
			}
		}
		if len(batch) < 256 {
			return nil
		}
	}
}

// All admission transactions acquire this row first. PostgreSQL serializes
// updates of the row; SQLite acquires its write reservation before any reads.
func lockAdmission(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, "UPDATE workspace_admission_lock SET id=1 WHERE id=1")
	return err
}

func checkAdmission(ctx context.Context, tx *sql.Tx, w shared.Workspace, limits shared.WorkspaceLimits, creation bool) error {
	type scope struct {
		name, predicate  string
		arg              []any
		created, running int
	}
	scopes := []scope{{"global", "1=1", nil, limits.Created, limits.Running}, {"project", "project_id=$1", []any{w.ProjectID}, limits.CreatedPerProject, limits.RunningPerProject}}
	if w.QuotaUserID != "" {
		scopes = append(scopes, scope{"user", "owner_id=$1", []any{w.QuotaUserID}, limits.CreatedPerUser, limits.RunningPerUser})
	}
	fail := func(name string, limit float64) error {
		return shared.WorkspaceLimitError{CodedError: shared.ErrQuotaExceeded, Scope: name, Limit: limit}
	}
	for _, s := range scopes {
		var created, running int
		var cpu float64
		var memory int64
		err := tx.QueryRowContext(ctx, "SELECT count(*),count(CASE WHEN reserved>0 THEN 1 END),COALESCE(sum(CASE WHEN reserved>0 THEN cpu ELSE 0 END),0),COALESCE(sum(CASE WHEN reserved>0 THEN memory_bytes ELSE 0 END),0) FROM workspace_admission WHERE "+s.predicate, s.arg...).Scan(&created, &running, &cpu, &memory)
		if err != nil {
			return err
		}
		if creation && s.created > 0 && created >= s.created {
			return fail(s.name+"_created", float64(s.created))
		}
		if w.State == "STOPPED" {
			continue
		}
		if s.running > 0 && running >= s.running {
			return fail(s.name+"_running", float64(s.running))
		}
		if s.name == "global" {
			if limits.CPU > 0 && cpu+w.CPULimit > limits.CPU {
				return fail("global_cpu", limits.CPU)
			}
			if limits.Memory > 0 && memory+w.MemoryLimitBytes > limits.Memory {
				return fail("global_memory", float64(limits.Memory))
			}
		}
	}
	return nil
}

func (s *Store) ReserveWorkspace(ctx context.Context, w *shared.Workspace, limits shared.WorkspaceLimits) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = lockAdmission(ctx, tx); err != nil {
		return err
	}
	var reserved int
	var operation string
	if err = tx.QueryRowContext(ctx, "SELECT owner_id,reserved,operation_id FROM workspace_admission WHERE workspace_id=$1", w.ID).Scan(&w.QuotaUserID, &reserved, &operation); err != nil {
		return err
	}
	if reserved == 0 {
		if err = checkAdmission(ctx, tx, *w, limits, false); err != nil {
			return err
		}
		operation = shared.NewID("start_")
	}
	if _, err = tx.ExecContext(ctx, "UPDATE workspace_admission SET reserved=2,operation_id=$2 WHERE workspace_id=$1", w.ID, operation); err != nil {
		return err
	}
	w.QuotaOperation = operation
	if err = writeWorkspace(ctx, tx, *w); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) CheckWorkspaceCapacity(ctx context.Context, w shared.Workspace, limits shared.WorkspaceLimits) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var reserved int
	if err = tx.QueryRowContext(ctx, "SELECT owner_id,reserved FROM workspace_admission WHERE workspace_id=$1", w.ID).Scan(&w.QuotaUserID, &reserved); err != nil {
		return err
	}
	if reserved != 0 {
		return nil
	}
	w.State = "STARTING"
	return checkAdmission(ctx, tx, w, limits, false)
}

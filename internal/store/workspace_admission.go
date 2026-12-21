package store

import (
	"agent-workbench/internal/jsonmetadata"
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

func workspaceLimitExceeded(scope string, limit float64) error {
	return shared.WorkspaceLimitError{CodedError: shared.ErrQuotaExceeded, Scope: scope, Limit: limit}
}

func checkAdmission(ctx context.Context, tx *sql.Tx, w shared.Workspace, limits shared.WorkspaceLimits, creation bool) error {
	if creation {
		var total, project, user int
		if err := tx.QueryRowContext(ctx, `SELECT count(*), count(CASE WHEN project_id=$1 THEN 1 END), count(CASE WHEN owner_id=$2 THEN 1 END) FROM workspace_admission`, w.ProjectID, w.QuotaUserID).Scan(&total, &project, &user); err != nil {
			return err
		}
		if limits.Created > 0 && total >= limits.Created {
			return workspaceLimitExceeded("global_created", float64(limits.Created))
		}
		if limits.CreatedPerProject > 0 && project >= limits.CreatedPerProject {
			return workspaceLimitExceeded("project_created", float64(limits.CreatedPerProject))
		}
		if w.QuotaUserID != "" && limits.CreatedPerUser > 0 && user >= limits.CreatedPerUser {
			return workspaceLimitExceeded("user_created", float64(limits.CreatedPerUser))
		}
	}
	if w.State == "STOPPED" {
		return nil
	}
	return checkRunningCapacity(ctx, tx, w, limits, "")
}

func checkRunningCapacity(ctx context.Context, tx *sql.Tx, w shared.Workspace, limits shared.WorkspaceLimits, excluding string) error {
	var running int
	var cpu float64
	var memory int64
	if err := tx.QueryRowContext(ctx, `SELECT count(*), COALESCE(sum(cpu),0), COALESCE(sum(memory_bytes),0) FROM workspace_admission WHERE reserved>0 AND workspace_id<>$1`, excluding).Scan(&running, &cpu, &memory); err != nil {
		return err
	}
	if limits.SharedWorker && running > 0 {
		return workspaceLimitExceeded("global_running", 1)
	}
	if limits.CPU > 0 && cpu+w.CPULimit > limits.CPU {
		return workspaceLimitExceeded("global_cpu", limits.CPU)
	}
	if limits.Memory > 0 && memory+w.MemoryLimitBytes > limits.Memory {
		return workspaceLimitExceeded("global_memory", float64(limits.Memory))
	}
	return nil
}

// ReviewAgentForCapacity is internal to admission. A caller's ordinary
// workspace view hides teammates' agents. Only consider a retained reservation
// in the same project that would actually free the resources this start needs.
// A reservation in the middle of starting (reserved=2) cannot be released.
func (s *Store) ReviewAgentForCapacity(ctx context.Context, target shared.Workspace, id string, limits shared.WorkspaceLimits) (shared.Workspace, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return shared.Workspace{}, err
	}
	defer tx.Rollback()
	record, err := jsonmetadata.Get[workspaceRecord](ctx, tx, `SELECT w.metadata FROM workspaces w
		JOIN workspace_admission a ON a.workspace_id=w.id
		JOIN workspace_admission requested ON requested.project_id=a.project_id
		WHERE w.id=$1 AND a.project_id=$2 AND a.reserved=1
		  AND requested.workspace_id=$3 AND requested.reserved=0`, id, target.ProjectID, target.ID)
	if err != nil {
		return shared.Workspace{}, err
	}
	w := record.workspace()
	if !target.PersonalAgent() || !w.PersonalAgent() || w.ID != id || w.ID == target.ID || w.ProjectID != target.ProjectID {
		return shared.Workspace{}, ErrNotFound
	}
	if err := checkRunningCapacity(ctx, tx, target, limits, id); err != nil {
		return shared.Workspace{}, err
	}
	return w, nil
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

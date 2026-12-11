package store

import (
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

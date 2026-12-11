package store

import (
	"agent-workbench/internal/leadership"
	"agent-workbench/internal/shared"
	"context"
	"database/sql"
	"encoding/json"
)

// A workspace can update only the task IDs it owns. A foreign ID does not
// discard valid changes in the same snapshot.
func (s *Store) SaveObservedTasks(ctx context.Context, workspace string, tasks []shared.Task) error {
	if len(tasks) == 0 {
		return nil
	}
	tx, err := leadership.Begin(ctx, s.DB)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	usage, err := lockMetadataUsage(ctx, tx, workspace, "tasks")
	if err != nil {
		return err
	}
	conflict := false
	for _, task := range tasks {
		if task.WorkspaceID != workspace {
			return ErrOwnership
		}
		data, err := json.Marshal(task)
		if err != nil {
			return err
		}
		size := int64(len(data))
		usage.attempted += size
		var previous, owner string
		var authoritative bool
		err = tx.QueryRowContext(ctx, `SELECT workspace_id,metadata,authoritative FROM task_metadata WHERE id=$1`, task.ID).Scan(&owner, &previous, &authoritative)
		added := int64(0)
		switch {
		case err == sql.ErrNoRows:
			added = 1
		case err != nil:
			return err
		case owner != workspace:
			conflict = true
			continue
		case previous == string(data):
			continue
		}
		delta := size - int64(len(previous))
		if size > WorkerMetadataRecordLimit || (!authoritative && !usage.fits(s.MetadataLimits.Tasks, added, delta)) {
			usage.rejected++
			if !s.MetadataLimits.ReportOnly || size > WorkerMetadataRecordLimit {
				continue
			}
		}
		res, err := tx.ExecContext(ctx, `INSERT INTO task_metadata(id,workspace_id,metadata) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata WHERE task_metadata.workspace_id=excluded.workspace_id`, task.ID, workspace, string(data))
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if n == 0 {
			conflict = true
			continue
		}
		if !authoritative {
			usage.rows += added
			usage.bytes += delta
		}
		usage.admitted += size
	}
	if err = usage.save(ctx, tx, workspace, "tasks"); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	if conflict {
		return ErrOwnership
	}
	return nil
}

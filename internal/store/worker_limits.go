package store

import (
	"context"
	"database/sql"

	"agent-workbench/internal/shared"
)

func migrateWorkerLimits(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `CREATE TABLE worker_soft_limits (
    project_id TEXT PRIMARY KEY,
    soft_limit INTEGER NOT NULL CHECK(soft_limit >= 0)
  )`)
	return err
}

// The empty project ID is reserved for the platform-wide setting. Missing
// rows use deployment defaults, while an explicit zero disables warnings.
func (s *Store) WorkerLimits(ctx context.Context, project string, defaults shared.WorkerLimitDefaults) (shared.WorkerLimits, error) {
	var out shared.WorkerLimits
	err := s.DB.QueryRowContext(ctx, `SELECT
   COALESCE((SELECT soft_limit FROM worker_soft_limits WHERE project_id=''), $1),
   COALESCE((SELECT soft_limit FROM worker_soft_limits WHERE project_id=$2), $3),
   count(*), count(CASE WHEN project_id=$2 THEN 1 END)
   FROM workspace_admission WHERE reserved>0`, defaults.Global, project, defaults.Project).Scan(&out.Global.SoftLimit, &out.Project.SoftLimit, &out.Global.Running, &out.Project.Running)
	return out, err
}

func (s *Store) SetWorkerLimit(ctx context.Context, project string, limit int) error {
	result, err := s.DB.ExecContext(ctx, `INSERT INTO worker_soft_limits(project_id,soft_limit)
 SELECT $1,$2 WHERE $1='' OR EXISTS (
   SELECT 1 FROM projects WHERE id=$1
   AND NOT EXISTS (SELECT 1 FROM deleted_resources WHERE kind='project' AND id=$1)
 )
 ON CONFLICT(project_id) DO UPDATE SET soft_limit=excluded.soft_limit`, project, limit)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n == 0 {
		return ErrNotFound
	}
	return err
}

// PendingStarts returns the number of new reservations per selected project.
// Keep projects with zero new reservations so the caller can authorize them.
func (s *Store) PendingStarts(ctx context.Context, selected map[string]bool) (map[string]int, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT workspace_id,project_id,reserved FROM workspace_admission`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	starts := map[string]int{}
	found := 0
	for rows.Next() {
		var id, project string
		var reserved int
		if err := rows.Scan(&id, &project, &reserved); err != nil {
			return nil, err
		}
		if selected[id] {
			found++
			n := starts[project]
			if reserved == 0 {
				n++
			}
			starts[project] = n
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if found != len(selected) {
		return nil, ErrNotFound
	}
	return starts, nil
}

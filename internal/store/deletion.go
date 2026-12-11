package store

import (
	"agent-workbench/internal/shared"
	"context"
	"net/http"
)

// Tombstones preserve ownership and delivery keys. Physical private disks are
// retained: the runtime contract has no portable purge operation.
func (s *Store) DeleteStopped(ctx context.Context, workspaces []shared.Workspace, project string) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = lockAdmission(ctx, tx); err != nil {
		return err
	}
	for _, ws := range workspaces {
		if ws.State != "STOPPED" {
			return shared.CodedError{Status: http.StatusConflict, Code: "STOP_WORKSPACE_FIRST"}
		}
		result, err := tx.ExecContext(ctx, "DELETE FROM workspace_admission WHERE workspace_id=$1 AND reserved=0", ws.ID)
		if err != nil {
			return err
		}
		n, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if n == 0 {
			var live int
			if err = tx.QueryRowContext(ctx, "SELECT count(*) FROM workspace_admission WHERE workspace_id=$1", ws.ID).Scan(&live); err != nil {
				return err
			}
			if live > 0 {
				return shared.CodedError{Status: 409, Code: "STOP_WORKSPACE_FIRST"}
			}
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO deleted_resources(kind,id) VALUES('workspace',$1) ON CONFLICT(kind,id) DO NOTHING`, ws.ID); err != nil {
			return err
		}
	}
	if project != "" {
		if _, err = tx.ExecContext(ctx, `INSERT INTO deleted_resources(kind,id) VALUES('project',$1) ON CONFLICT(kind,id) DO NOTHING`, project); err != nil {
			return err
		}
	}
	return tx.Commit()
}

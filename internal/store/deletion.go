package store

import (
	"agent-workbench/internal/shared"
	"context"
	"net/http"
)

// DeletedWorkspaceInProject distinguishes an actual deletion from an invisible
// worker. The same viewer and project checks apply even after deletion.
func (s *Store) DeletedWorkspaceInProject(ctx context.Context, project, id string) (bool, error) {
	ws, err := s.workspaceMetadata(ctx, `SELECT w.metadata FROM workspaces w JOIN deleted_resources d ON d.kind='workspace' AND d.id=w.id WHERE w.id=$1`, id)
	if err == ErrNotFound {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return ws.ProjectID == project, nil
}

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
		// Release the internal project binding without recycling a user's
		// idempotency key or reattaching old threads to the replacement.
		if ws.ProjectAgent {
			if _, err = tx.ExecContext(ctx, `UPDATE workspaces SET create_key=$1 WHERE id=$2`, ":deleted-agent:"+ws.ID, ws.ID); err != nil {
				return err
			}
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO deleted_resources(kind,id) VALUES('workspace',$1) ON CONFLICT(kind,id) DO NOTHING`, ws.ID); err != nil {
			return err
		}
	}
	if project != "" {
		for _, q := range []string{
			"DELETE FROM build_space_work WHERE project_id=$1",
			"DELETE FROM build_spaces WHERE project_id=$1",
			"DELETE FROM conversation_pins WHERE project_id=$1",
			"DELETE FROM dataset_connections WHERE project_id=$1",
			"DELETE FROM data_connections WHERE project_id=$1",
		} {
			if _, err = tx.ExecContext(ctx, q, project); err != nil {
				return err
			}
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO deleted_resources(kind,id) VALUES('project',$1) ON CONFLICT(kind,id) DO NOTHING`, project); err != nil {
			return err
		}
	}
	return tx.Commit()
}

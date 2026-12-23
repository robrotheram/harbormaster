package store

import (
	"context"
	"database/sql"
	"errors"

	"agent-workbench/internal/jsonmetadata"
)

func CheckoutTargets(ctx context.Context, tx *sql.Tx, project, id string) (map[string]string, error) {
	type record struct {
		Targets map[string]string `json:"targets"`
	}
	f, err := jsonmetadata.Get[record](ctx, tx, `SELECT f.metadata FROM features f JOIN feature_work w ON f.project_id=w.project_id AND f.id=w.feature_id WHERE w.project_id=$1 AND w.work_id=$2`, project, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return f.Targets, err
}

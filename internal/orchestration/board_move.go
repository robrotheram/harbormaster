package orchestration

import (
	"agent-workbench/internal/shared"
	"context"
	"database/sql"
	"encoding/json"
	"time"
)

func MoveBoardWork(ctx context.Context, tx *sql.Tx, previous shared.WorkItem, target string, previousDone bool, now time.Time) (shared.WorkItem, error) {
	var raw string
	if err := tx.QueryRowContext(ctx, `SELECT metadata FROM work_items WHERE project_id=$1 AND id=$2`, previous.ProjectID, previous.ID).Scan(&raw); err != nil {
		return previous, err
	}
	var work shared.WorkItem
	if err := json.Unmarshal([]byte(raw), &work); err != nil {
		return previous, err
	}
	if work.State != previous.State || work.LatestAttemptID != previous.LatestAttemptID || !work.UpdatedAt.Equal(previous.UpdatedAt) {
		return previous, ErrConflict
	}
	if work.LatestAttemptID != "" {
		var prior string
		if err := tx.QueryRowContext(ctx, `SELECT metadata FROM work_attempts WHERE project_id=$1 AND work_item_id=$2 AND id=$3 AND active_workspace IS NULL`, work.ProjectID, work.ID, work.LatestAttemptID).Scan(&prior); err != nil {
			return previous, err
		}
		var attempt shared.WorkAttempt
		if err := json.Unmarshal([]byte(prior), &attempt); err != nil {
			return previous, err
		}
		decision := attempt.ReviewState
		if decision == "" && previousDone {
			decision = "accepted"
			if work.State == "closed" {
				decision = "closed"
			}
		}

		if decision != "" {
			if _, err := tx.ExecContext(ctx, `INSERT INTO work_review_history(id,project_id,work_item_id,attempt_id,decision,at) VALUES($1,$2,$3,$4,$5,$6)`, shared.NewID("review_"), work.ProjectID, work.ID, attempt.ID, decision, now.UTC().Format(time.RFC3339Nano)); err != nil {
				return previous, err
			}
		}
		attempt.ReviewState = ""
		if target == "closed" {
			attempt.ReviewState = "closed"
		}
		attempt.UpdatedAt = now.UTC()
		data, _ := json.Marshal(attempt)
		result, e := tx.ExecContext(ctx, `UPDATE work_attempts SET metadata=$1 WHERE project_id=$2 AND id=$3 AND metadata=$4 AND active_workspace IS NULL`, string(data), work.ProjectID, attempt.ID, prior)
		if e != nil {
			return previous, e
		}
		if n, _ := result.RowsAffected(); n != 1 {
			return previous, ErrConflict
		}
	}
	work.Approval = nil
	work.ProviderIntegration = nil
	work.State = target
	work.UpdatedAt = now.UTC()
	if err := compareAndSwapWork(ctx, tx, previous.ProjectID, work.ID, raw, work); err != nil {
		return previous, err
	}
	return work, nil
}

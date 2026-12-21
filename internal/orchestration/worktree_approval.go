package orchestration

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"agent-workbench/internal/jsonmetadata"
	"agent-workbench/internal/shared"
)

// RecordWorktreeDecision persists the checked snapshot and the audit history
// together. Approval leaves the attempt open until Git confirms integration.
// The caller holds the work lock across authorization and the Git operation.
func (r Repository) RecordWorktreeDecision(ctx context.Context, item shared.WorkItem, review shared.WorktreeReviewRequest, result shared.WorktreeReview, actor string, now time.Time) error {
	if item.FileSpace != "worktree" || actor == "" || item.LatestAttemptID != review.Attempt || !review.Valid() || result.Version != review.Version {
		return ErrConflict
	}
	tx, err := r.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	attempt, err := jsonmetadata.Get[shared.WorkAttempt](ctx, tx, `SELECT metadata FROM work_attempts WHERE id=$1 AND project_id=$2 AND work_item_id=$3 AND active_workspace IS NULL`, review.Attempt, item.ProjectID, item.ID)
	if err != nil {
		return err
	}
	before, _ := json.Marshal(item)
	at := now.UTC()
	switch review.Action {
	case "approve":
		if item.State != "awaiting_review" && item.State != "completed" || item.ReviewerID != "" && item.ReviewerID != actor {
			return ErrConflict
		}
		if a := item.Approval; a != nil && a.Version == review.Version && a.Attempt == review.Attempt && a.IntegratedAt == nil && a.Reviewer == actor {
			// A retried POST must not duplicate or replace the first decision.
			return nil
		}
		a := shared.WorktreeApproval{Repositories: result.Repositories, Attempt: review.Attempt, Version: review.Version, Reviewer: actor, At: at, Note: strings.TrimSpace(review.Message)}
		attempt.Approvals = append(attempt.Approvals, a)
		attempt.ReviewState, attempt.ReviewedBy = "", ""
		item.State = "awaiting_review"
		item.Approval = &a
	case "integrate":
		if item.State != "awaiting_review" || item.Approval == nil || len(attempt.Approvals) == 0 {
			return ErrConflict
		}
		a := attempt.Approvals[len(attempt.Approvals)-1]
		if a.Version != review.Version || a.Attempt != review.Attempt || a.Reviewer != item.Approval.Reviewer || a.IntegratedAt != nil || item.Approval.Version != a.Version {
			return ErrConflict
		}
		a.IntegratedAt, a.IntegratedBy = &at, actor
		a.Repositories = result.Repositories
		attempt.Approvals[len(attempt.Approvals)-1] = a
		attempt.ReviewState, attempt.ReviewedBy = "accepted", a.Reviewer
		item.State = "completed"
		item.Approval = &a
	default:
		return ErrInvalidWork
	}
	item.UpdatedAt, attempt.UpdatedAt = at, at
	if err = compareAndSwapWork(ctx, tx, item.ProjectID, item.ID, string(before), item); err != nil {
		return err
	}
	data, err := json.Marshal(attempt)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE work_attempts SET metadata=$1 WHERE id=$2 AND project_id=$3`, string(data), attempt.ID, item.ProjectID); err != nil {
		return err
	}
	return tx.Commit()
}

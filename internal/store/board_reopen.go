package store

import (
	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/shared"
	"context"

	"time"
)

// MoveBoardWork changes planning and task status together. It retains the last
// decision, clears the current review, and never creates or dispatches an attempt.
func (s *Store) MoveBoardWork(ctx context.Context, board BoardItem, expected int, previous shared.WorkItem, now time.Time) (shared.WorkItem, error) {
	target := map[string]string{"planned": "planned", "running": "in_progress", "review": "awaiting_review", "done": "closed"}[board.Stage]
	if target == "" || !(BoardStage(previous.State) == "done" || previous.State == "planned" || previous.State == "in_progress" || previous.State == "awaiting_review") {
		return previous, orchestration.ErrConflict
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return previous, err
	}
	defer tx.Rollback()
	work, err := orchestration.MoveBoardWork(ctx, tx, previous, target, BoardStage(previous.State) == "done", now)
	if err != nil {
		return previous, err
	}
	board.ExecutionState = target
	if err = s.saveBoardItem(ctx, tx, board, expected); err != nil {
		return previous, err
	}
	return work, tx.Commit()
}

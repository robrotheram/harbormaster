package orchestration

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"agent-workbench/internal/jsonmetadata"
	"agent-workbench/internal/shared"
)

func (r Repository) Attempts(ctx context.Context, project, id string) ([]shared.WorkAttempt, error) {
	if _, err := r.Work(ctx, project, id); err != nil {
		return nil, err
	}
	return jsonmetadata.Query[shared.WorkAttempt](ctx, r.DB, `SELECT metadata FROM work_attempts WHERE project_id=$1 AND work_item_id=$2 ORDER BY id`, project, id)
}
func (r Repository) AttemptByDeliveryKey(ctx context.Context, project, id, key string) (shared.WorkAttempt, error) {
	body, err := r.AttemptReceipt(ctx, project, id, key)
	var attempt shared.WorkAttempt
	if err == nil {
		err = json.Unmarshal(body, &attempt)
	}
	return attempt, err
}
func (r Repository) AttemptReceipt(ctx context.Context, project, id, key string) ([]byte, error) {
	var body []byte
	err := r.DB.QueryRowContext(ctx, `SELECT metadata FROM work_attempts WHERE project_id=$1 AND work_item_id=$2 AND delivery_key=$3`, project, id, key).Scan(&body)
	return body, err
}

func (r Repository) Attempt(ctx context.Context, project, work, id string) (shared.WorkAttempt, error) {
	return jsonmetadata.Get[shared.WorkAttempt](ctx, r.DB, `SELECT metadata FROM work_attempts WHERE project_id=$1 AND work_item_id=$2 AND id=$3`, project, work, id)
}

func (r Repository) RunWork(ctx context.Context, project, id, key string, now time.Time) (shared.WorkAttempt, error) {
	return r.runWork(ctx, project, id, key, "", nil, nil, now)
}

func (r Repository) RunWorkWithSelection(ctx context.Context, project, id, key, target string, selection *shared.AgentModel, now time.Time) (shared.WorkAttempt, error) {
	return r.runWork(ctx, project, id, key, target, nil, selection, now)
}

// WorkRevision contains private file references, never conversational content.
type WorkRevision struct {
	ResumeCodex                     bool
	ChatOwnerID                     string
	AutomaticWorker                 bool
	ExpectedAttemptID, Path, Digest string
	WorkspaceID                     string
	Selection                       *shared.AgentModel
}

func (r Repository) ContinueWork(ctx context.Context, project, id, key string, revision WorkRevision, now time.Time) (shared.WorkAttempt, error) {
	if (revision.ExpectedAttemptID != "" && !shared.ValidID(revision.ExpectedAttemptID)) || !shared.ValidProjectFile(revision.Path) || len(revision.Digest) != 64 || (revision.WorkspaceID != "" && !shared.ValidID(revision.WorkspaceID)) {
		return shared.WorkAttempt{}, ErrInvalidWork
	}
	return r.runWork(ctx, project, id, key, "", &revision, revision.Selection, now)
}

func (r Repository) runWork(ctx context.Context, project, id, key, target string, revision *WorkRevision, selection *shared.AgentModel, now time.Time) (shared.WorkAttempt, error) {
	if !shared.ValidKey(key) || (selection != nil && (!shared.ValidWorkSelection(selection.Provider, selection.Model) || !shared.ValidReasoningEffort(selection.Provider, selection.ReasoningEffort))) {
		return shared.WorkAttempt{}, ErrInvalidWork
	}
	tx, err := r.DB.BeginTx(ctx, nil)
	if err != nil {
		return shared.WorkAttempt{}, err
	}
	defer tx.Rollback()
	a, err := jsonmetadata.Get[shared.WorkAttempt](ctx, tx, `SELECT metadata FROM work_attempts WHERE project_id=$1 AND work_item_id=$2 AND delivery_key=$3`, project, id, key)
	if err == nil {
		if revision != nil && (a.ParentAttemptID != revision.ExpectedAttemptID || a.SpecificationPath != revision.Path || a.SpecificationDigest != revision.Digest || (revision.WorkspaceID != "" && a.WorkspaceID != revision.WorkspaceID)) {
			return a, ErrConflict
		}
		if selection != nil && (a.Provider != selection.Provider || a.Model != selection.Model || a.ReasoningEffort != selection.ReasoningEffort) {
			return a, ErrConflict
		}
		return a, err
	}
	if err != sql.ErrNoRows {
		return a, err
	}
	var old string
	if err = tx.QueryRowContext(ctx, `SELECT metadata FROM work_items WHERE project_id=$1 AND id=$2`, project, id).Scan(&old); err != nil {
		return a, err
	}
	var item shared.WorkItem
	if err = json.Unmarshal([]byte(old), &item); err != nil {
		return a, err
	}
	firstMessage := revision != nil && revision.ExpectedAttemptID == "" && item.State == "draft" &&
		item.LatestAttemptID == "" && item.SpecificationPath == "" && item.SpecificationDigest == ""
	if item.WorkspaceID == "" || (!firstMessage && (item.SpecificationPath == "" || item.SpecificationDigest == "")) {
		return a, ErrConflict
	}
	if !workActorAllowed(ctx, item) {
		return a, ErrConflict
	}
	if revision != nil && (item.LatestAttemptID != revision.ExpectedAttemptID || (!firstMessage && revision.ExpectedAttemptID == "")) {
		return a, ErrConflict
	}
	switch item.State {
	case "draft", "planned", "in_progress", "changes_requested", "failed", "cancelled", "awaiting_review":
	case "completed":
		if revision == nil {
			return a, ErrConflict
		}
	default:
		return a, ErrConflict
	}
	// Rebind only with the new attempt so rejection never moves existing work.
	if target != "" && target != item.WorkspaceID {
		if !shared.ValidID(target) {
			return a, ErrConflict
		}
		if !item.AutomaticWorker {
			// The API authorized the replacement. Recheck deletion against the
			// current binding in this transaction before committing the new attempt.
			var deleted bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM deleted_resources WHERE kind='workspace' AND id=$1)`, item.WorkspaceID).Scan(&deleted); err != nil {
				return a, err
			}
			if !deleted {
				return a, ErrConflict
			}
			item.AutomaticWorker = true
		}
		item.WorkspaceID = target
	}
	var resumeTaskID string
	if revision != nil && !firstMessage {
		// Older attempts predate specification snapshots. Retain their original
		// references before advancing the parent to its next instruction.
		prior, err := jsonmetadata.Get[shared.WorkAttempt](ctx, tx, `SELECT metadata FROM work_attempts WHERE id=$1 AND work_item_id=$2 AND project_id=$3`, item.LatestAttemptID, id, project)
		if err != nil {
			return a, err
		}
		// Only the authorized snapshot for this exact parent can opt in.
		// A handoff retains the worktree but never inherits a native thread.
		if revision.ResumeCodex && prior.State == "awaiting_review" && prior.WorkspaceID == revision.WorkspaceID && prior.ChatOwnerID == revision.ChatOwnerID {
			resumeTaskID = prior.TaskID
		}
		if prior.SpecificationPath == "" {
			prior.SpecificationPath, prior.SpecificationDigest = item.SpecificationPath, item.SpecificationDigest
		}
		if item.State == "completed" {
			prior.ReviewState = "accepted"
		} else if item.State == "awaiting_review" {
			prior.ReviewState = "changes_requested"
		}
		if !prior.SelectionRecorded {
			prior.Provider, prior.Model, prior.ReasoningEffort, prior.SelectionRecorded = item.Provider, item.Model, item.ReasoningEffort, true
		}
		pb, _ := json.Marshal(prior)
		if _, err = tx.ExecContext(ctx, `UPDATE work_attempts SET metadata=$1 WHERE id=$2 AND project_id=$3`, string(pb), prior.ID, project); err != nil {
			return a, err
		}
	}
	if revision != nil {
		item.ChatOwnerID = revision.ChatOwnerID
		item.SpecificationPath, item.SpecificationDigest = revision.Path, revision.Digest
		if revision.WorkspaceID != "" {
			item.WorkspaceID = revision.WorkspaceID
			item.AutomaticWorker = revision.AutomaticWorker
		}
	}
	if selection != nil {
		item.Provider, item.Model, item.ReasoningEffort = selection.Provider, selection.Model, selection.ReasoningEffort
	}
	fileSpace := item.FileSpace
	if fileSpace == "" {
		fileSpace = "worker"
		if item.LatestAttemptID == "" {
			fileSpace = "auto"
		}
	}
	a = shared.WorkAttempt{ChatOwnerID: item.ChatOwnerID, FileSpace: fileSpace, Provider: item.Provider, Model: item.Model, ReasoningEffort: item.ReasoningEffort, SelectionRecorded: true, ID: shared.NewID("attempt_"), WorkItemID: id, WorkspaceID: item.WorkspaceID, SpecificationPath: item.SpecificationPath, SpecificationDigest: item.SpecificationDigest, State: "queued", Artifacts: []shared.WorkArtifact{}, CreatedAt: now.UTC(), UpdatedAt: now.UTC()}
	if r.CheckoutTargets != nil && item.Kind == "software" && fileSpace != "worker" {
		a.CheckoutTargets, err = r.CheckoutTargets(ctx, tx, project, id)
		if err != nil {
			return a, err
		}
	}
	if revision != nil {
		a.ParentAttemptID = revision.ExpectedAttemptID
		if a.Provider == "codex" || a.Provider == "" {
			a.ResumeTaskID = resumeTaskID
		}
	}
	ab, _ := json.Marshal(a)
	if _, err = tx.ExecContext(ctx, `INSERT INTO work_attempts(id,work_item_id,project_id,workspace_id,delivery_key,active_workspace,metadata) VALUES($1,$2,$3,$4,$5,$4,$6)`, a.ID, id, project, item.WorkspaceID, key, string(ab)); err != nil {
		if workUniqueConflict(err) {
			return a, ErrConflict
		}
		return a, err
	}
	item.Approval = nil
	item.ProviderIntegration = nil
	item.LatestAttemptID = a.ID
	item.State = "queued"
	item.UpdatedAt = now.UTC()
	if err = compareAndSwapWork(ctx, tx, project, id, old, item); err != nil {
		return a, err
	}
	return a, tx.Commit()
}

func attemptFinished(a shared.WorkAttempt) bool {
	return a.State == "failed" || a.State == "cancelled" || a.State == "awaiting_review"
}

func (r Repository) saveAttempt(ctx context.Context, project string, a shared.WorkAttempt) error {
	tx, err := r.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var old string
	if err = tx.QueryRowContext(ctx, `SELECT metadata FROM work_items WHERE project_id=$1 AND id=$2`, project, a.WorkItemID).Scan(&old); err != nil {
		return err
	}
	var item shared.WorkItem
	if err = json.Unmarshal([]byte(old), &item); err != nil {
		return err
	}
	ab, _ := json.Marshal(a)
	var active any = a.WorkspaceID
	if attemptFinished(a) {
		active = nil
	}
	if _, err = tx.ExecContext(ctx, `UPDATE work_attempts SET metadata=$1,active_workspace=$2 WHERE id=$3 AND project_id=$4`, string(ab), active, a.ID, project); err != nil {
		return err
	}
	if item.LatestAttemptID == a.ID {
		if a.FileSpace == "worker" || a.FileSpace == "worktree" {
			item.FileSpace = a.FileSpace
		}
		item.State = a.State
		if item.State == "dispatching" {
			item.State = "queued"
		}
		if item.State == "cancel_requested" {
			item.State = "running"
		}
		item.UpdatedAt = a.UpdatedAt
		if err = compareAndSwapWork(ctx, tx, project, item.ID, old, item); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// ReviewRevisionBy checks the actor and reviewed revision in the same snapshot
// used by the compare-and-swap update.
func (r Repository) ReviewRevisionBy(ctx context.Context, project, id, decision, expected, actor, feedback string, now time.Time) (shared.WorkItem, error) {
	if expected == "" || (decision != "accepted" && decision != "changes_requested" && decision != "closed") {
		return shared.WorkItem{}, ErrInvalidWork
	}
	item, err := r.Work(ctx, project, id)
	if err != nil {
		return item, err
	}
	if item.FileSpace == "worktree" && decision == "accepted" {
		return item, ErrConflict
	}
	discard := decision == "closed" && item.FileSpace == "worktree" && (actor == "operator" || item.ControllerID == actor)
	if !discard && actor != "" && item.ReviewerID != "" && item.ReviewerID != actor {
		return item, ErrConflict
	}
	if item.LatestAttemptID != expected {
		return item, ErrConflict
	}
	target := "changes_requested"
	if decision == "accepted" {
		target = "completed"
	}
	if decision == "closed" {
		target = "closed"
	}
	if item.State == target {
		return item, nil
	}
	if item.State != "awaiting_review" {
		return item, ErrConflict
	}
	old, _ := json.Marshal(item)
	item.Approval = nil
	item.State = target
	item.UpdatedAt = now.UTC()
	tx, err := r.DB.BeginTx(ctx, nil)
	if err != nil {
		return item, err
	}
	defer tx.Rollback()
	if err = compareAndSwapWork(ctx, tx, project, id, string(old), item); err != nil {
		return item, err
	}
	if item.LatestAttemptID != "" {
		attempt, err := jsonmetadata.Get[shared.WorkAttempt](ctx, tx, `SELECT metadata FROM work_attempts WHERE id=$1 AND project_id=$2 AND work_item_id=$3`, item.LatestAttemptID, project, id)
		if err != nil {
			return item, err
		}
		attempt.ReviewFeedback = feedback
		attempt.ReviewState = decision
		attempt.ReviewedBy = actor
		attempt.UpdatedAt = now.UTC()
		data, _ := json.Marshal(attempt)
		if _, err = tx.ExecContext(ctx, `UPDATE work_attempts SET metadata=$1 WHERE id=$2 AND project_id=$3`, string(data), attempt.ID, project); err != nil {
			return item, err
		}
	}
	if err = tx.Commit(); err != nil {
		return item, err
	}
	return item, nil
}
func (r Repository) CancelWork(ctx context.Context, project, id string, now time.Time) (shared.WorkItem, error) {
	item, err := r.Work(ctx, project, id)
	if err != nil {
		return item, err
	}
	if item.State == "draft" || item.State == "cancelled" {
		return r.CancelDraft(ctx, project, id, now)
	}
	attempts, err := r.Attempts(ctx, project, id)
	if err != nil {
		return item, err
	}
	for _, a := range attempts {
		if a.ID == item.LatestAttemptID && (shared.Active(a.State) || a.State == "dispatching" || a.State == "blocked") {
			a.State = "cancel_requested"
			a.UpdatedAt = now.UTC()
			err = r.saveAttempt(ctx, project, a)
			if err != nil {
				return item, err
			}
			return r.Work(ctx, project, id)
		}
	}
	return item, ErrConflict
}

func workUniqueConflict(err error) bool {
	var postgres interface{ SQLState() string }
	if errors.As(err, &postgres) && postgres.SQLState() == "23505" {
		return true
	}
	var sqlite interface{ Code() int }
	return errors.As(err, &sqlite) && (sqlite.Code() == 2067 || sqlite.Code() == 1555)
}

// WorkspaceInUse includes accepted attempts that have not reached the worker yet.
// The unique active_workspace constraint remains the final admission check.
func (r Repository) WorkspaceInUse(ctx context.Context, workspace string) (bool, error) {
	var busy bool
	err := r.DB.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM work_attempts WHERE active_workspace=$1)", workspace).Scan(&busy)
	return busy, err
}

package orchestration

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"slices"
	"strings"
	"time"

	"agent-workbench/internal/jsonmetadata"
	"agent-workbench/internal/shared"
)

var ErrInvalidWork = &shared.CodedError{Status: shared.StatusBadRequest, Code: "INVALID_REQUEST"}

// CreateWork durably creates a draft. Acceptance/execution is deliberately a
// separate operation: saving a reference does not prove its bytes were verified.
func (r Repository) CreateWork(ctx context.Context, item shared.WorkItem, key string) (shared.WorkItem, bool, error) {
	if !shared.ValidWorkSelection(item.Provider, item.Model) || !shared.ValidReasoningEffort(item.Provider, item.ReasoningEffort) || !shared.ValidID(item.ProjectID) || !shared.ValidID(item.WorkspaceID) || !shared.ValidKey(key) {
		return shared.WorkItem{}, false, ErrInvalidWork
	}
	if item.SpecificationPath != "" || item.SpecificationDigest != "" {
		if !shared.ValidProjectFile(item.SpecificationPath) || len(item.SpecificationDigest) != 64 || item.SpecificationDigest != strings.ToLower(item.SpecificationDigest) {
			return shared.WorkItem{}, false, ErrInvalidWork
		}
		if _, err := hex.DecodeString(item.SpecificationDigest); err != nil {
			return shared.WorkItem{}, false, ErrInvalidWork
		}
	}
	for _, path := range item.ArtifactPaths {
		if !shared.ValidProjectFile(path) {
			return shared.WorkItem{}, false, ErrInvalidWork
		}
	}
	if len(item.ArtifactPaths) > 32 {
		return shared.WorkItem{}, false, ErrInvalidWork
	}
	if !shared.ValidWorkKind(item.Kind) {
		return shared.WorkItem{}, false, ErrInvalidWork
	}
	hash := sha256.Sum256([]byte(item.ProjectID + "\x00" + key))
	item.ID = "work_" + hex.EncodeToString(hash[:16])
	item.State = "draft"
	item.CreatedAt = item.CreatedAt.UTC()
	item.UpdatedAt = item.CreatedAt
	body, err := json.Marshal(item)
	if err != nil {
		return item, false, err
	}
	result, err := r.DB.ExecContext(ctx, `INSERT INTO work_items(id,project_id,create_key,metadata) VALUES($1,$2,$3,$4) ON CONFLICT(project_id,create_key) DO NOTHING`, item.ID, item.ProjectID, key, string(body))
	if err != nil {
		return item, false, err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return item, false, err
	}
	stored, err := r.Work(ctx, item.ProjectID, item.ID)
	if err == nil && (stored.Provider != item.Provider || stored.Model != item.Model || stored.ReasoningEffort != item.ReasoningEffort || stored.WorkspaceID != item.WorkspaceID || stored.SpecificationPath != item.SpecificationPath || stored.SpecificationDigest != item.SpecificationDigest || stored.Kind != item.Kind || !slices.Equal(stored.ArtifactPaths, item.ArtifactPaths)) {
		err = ErrConflict
	}
	return stored, n == 1, err
}

func (r Repository) Work(ctx context.Context, project, id string) (shared.WorkItem, error) {
	return jsonmetadata.Get[shared.WorkItem](ctx, r.DB, `SELECT metadata FROM work_items WHERE project_id=$1 AND id=$2`, project, id)
}

func (r Repository) WorkByCreateKey(ctx context.Context, project, key string) (shared.WorkItem, error) {
	return WorkByCreateKey(ctx, r.DB, project, key)
}
func WorkByCreateKey(ctx context.Context, db interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, project, key string) (shared.WorkItem, error) {
	return jsonmetadata.Get[shared.WorkItem](ctx, db, `SELECT metadata FROM work_items WHERE project_id=$1 AND create_key=$2`, project, key)
}
func InsertPlannedWork(ctx context.Context, tx *sql.Tx, work shared.WorkItem, key string) error {
	data, err := json.Marshal(work)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO work_items(id,project_id,create_key,metadata) VALUES($1,$2,$3,$4)`, work.ID, work.ProjectID, key, string(data))
	return err
}

func (r Repository) WorkItems(ctx context.Context, project string) ([]shared.WorkItem, error) {
	items, _, err := r.WorkItemsPage(ctx, project, "")
	return items, err
}

// Thread activity can change while the caller pages through a project. Use
// the immutable work ID as the cursor and read one extra row to detect more.
func (r Repository) WorkItemsPage(ctx context.Context, project, after string) ([]shared.WorkItem, string, error) {
	const limit = 200
	items, err := jsonmetadata.Query[shared.WorkItem](ctx, r.DB, `SELECT metadata FROM work_items
		WHERE project_id=$1 AND id>$2 ORDER BY id LIMIT $3`, project, after, limit+1)
	if err != nil || len(items) <= limit {
		return items, "", err
	}
	return items[:limit], items[limit-1].ID, nil
}

// SetWorkArchived changes thread visibility using the authorized snapshot.
func (r Repository) SetWorkArchived(ctx context.Context, item shared.WorkItem, archived bool) (shared.WorkItem, error) {
	if item.Archived == archived {
		return item, nil
	}
	updated := item
	updated.Archived = archived
	return updated, r.ReplaceWork(ctx, item, updated)
}

// CancelDraft uses compare-and-swap so a stale cancellation cannot overwrite
// a newer state. Repeated cancellation returns the existing cancelled record.
func (r Repository) CancelDraft(ctx context.Context, project, id string, now time.Time) (shared.WorkItem, error) {
	item, err := r.Work(ctx, project, id)
	if err != nil {
		return item, err
	}
	if item.State == "cancelled" {
		return item, nil
	}
	if item.State != "draft" {
		return item, ErrConflict
	}
	updated := item
	updated.State = "cancelled"
	updated.UpdatedAt = now.UTC()
	return updated, r.ReplaceWork(ctx, item, updated)
}

func (r Repository) ReplaceWork(ctx context.Context, previous, updated shared.WorkItem) error {
	old, err := json.Marshal(previous)
	if err != nil {
		return err
	}
	return compareAndSwapWork(ctx, r.DB, previous.ProjectID, previous.ID, string(old), updated)
}
func compareAndSwapWork(ctx context.Context, db interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}, project, id, previous string, updated shared.WorkItem) error {
	body, err := json.Marshal(updated)
	if err != nil {
		return err
	}
	result, err := db.ExecContext(ctx, `UPDATE work_items SET metadata=$1 WHERE project_id=$2 AND id=$3 AND metadata=$4`, string(body), project, id, previous)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n != 1 {
		return ErrConflict
	}
	return err
}

// ClaimWorkRequest retains only a fingerprint, allowing partial provisioning to
// reconcile without accepting a different request under the same delivery key.
func (r Repository) ClaimWorkRequest(ctx context.Context, project, key, fingerprint string) error {
	_, err := r.DB.ExecContext(ctx, `INSERT INTO work_create_requests(project_id,create_key,fingerprint) VALUES($1,$2,$3) ON CONFLICT(project_id,create_key) DO NOTHING`, project, key, fingerprint)
	if err != nil {
		return err
	}
	var prior string
	err = r.DB.QueryRowContext(ctx, `SELECT fingerprint FROM work_create_requests WHERE project_id=$1 AND create_key=$2`, project, key).Scan(&prior)
	if err == nil && prior != fingerprint {
		return ErrConflict
	}
	return err
}

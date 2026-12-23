package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"agent-workbench/internal/jsonmetadata"
	"agent-workbench/internal/shared"
)

func migrateFeatures(ctx context.Context, tx *sql.Tx) error {
	for _, q := range []string{
		`CREATE TABLE features (project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,id TEXT NOT NULL, revision INTEGER NOT NULL,metadata TEXT NOT NULL,PRIMARY KEY(project_id,id))`,
		`CREATE TABLE feature_work (project_id TEXT NOT NULL,feature_id TEXT NOT NULL,work_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,PRIMARY KEY(project_id,work_id),FOREIGN KEY(project_id,feature_id) REFERENCES features(project_id,id) ON DELETE CASCADE)`,
	} {
		if _, err := tx.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	return nil
}

type FeatureBrief struct {
	Title          string   `json:"title"`
	Example        string   `json:"example"`
	Exclusions     string   `json:"exclusions,omitempty"`
	Owner          string   `json:"owner"`
	Reviewer       string   `json:"reviewer,omitempty"`
	Risk           string   `json:"risk"`
	Services       []string `json:"services"`
	TestServices   []string `json:"test_services"`
	Contracts      []string `json:"contracts"`
	Design         string   `json:"design,omitempty"`
	DesignRevision int      `json:"design_revision,omitempty"`
}

type FeatureEvent struct {
	Action    string    `json:"action"`
	Actor     string    `json:"actor"`
	At        time.Time `json:"at"`
	Note      string    `json:"note,omitempty"`
	Brief     int       `json:"brief"`
	Candidate int       `json:"candidate,omitempty"`
}

type FeatureSnapshot struct {
	shared.FeatureCandidate
	Attempts    map[string]string `json:"attempts"`
	Number      int               `json:"number"`
	Brief       int               `json:"brief"`
	TestPlan    string            `json:"test_plan"`
	Environment string            `json:"environment,omitempty"`
	Build       *FeatureBuild     `json:"build,omitempty"`
}

// FeatureBuild records an administrator's assertion about a deployed review
// app. It is independent of source review, CI checks and human acceptance.
type FeatureBuild struct {
	AppURL    string                `json:"app_url"`
	Services  []FeatureBuildService `json:"services"`
	ExpiresAt time.Time             `json:"expires_at"`
	Actor     string                `json:"actor"`
	At        time.Time             `json:"at"`
}

type FeatureBuildService struct {
	Name   string `json:"name"`
	Tree   string `json:"tree"`
	Digest string `json:"digest"`
	URL    string `json:"url,omitempty"`
}

type ReviewLink struct {
	ConnectionID string `json:"connection_id"`
	Number       int    `json:"number"`
}
type Feature struct {
	ReviewLinksConfirmed bool                  `json:"review_links_confirmed,omitempty"`
	Targets              map[string]string     `json:"targets,omitempty"`
	Reviews              map[string]ReviewLink `json:"reviews,omitempty"`
	Briefs               []FeatureBrief        `json:"briefs,omitempty"`
	Previous             []FeatureSnapshot     `json:"previous,omitempty"`
	FeatureBrief
	ID              string           `json:"id"`
	ProjectID       string           `json:"project_id"`
	Revision        int              `json:"revision"`
	Brief           int              `json:"brief"`
	Stage           string           `json:"stage"`
	WorkIDs         []string         `json:"work_ids"`
	ChangedServices []string         `json:"changed_services,omitempty"`
	UpdatedAt       time.Time        `json:"updated_at"`
	History         []FeatureEvent   `json:"history"`
	Snapshot        *FeatureSnapshot `json:"snapshot,omitempty"`
	// A directly confirmed integration has no test candidate. Pin the task
	// attempts so release and verification refer to the same delivery.
	IntegratedAttempts map[string]string `json:"integrated_attempts,omitempty"`
}

// AllowsDirectReview covers features without a required or active test.
// The project still determines where review and integration happen.
func (f Feature) AllowsDirectReview() bool {
	return f.Risk == "local" && f.Reviewer == "" && f.Stage == "building"
}

// TaskIntegrated also recognizes earlier deliveries when a feature is
// reopened for follow-up work. A new attempt always needs its own decision.
func (f Feature) TaskIntegrated(item shared.WorkItem) bool {
	if item.State != "completed" || item.LatestAttemptID == "" {
		return false
	}
	if a := item.Approval; a != nil && a.IntegratedAt != nil && a.Attempt == item.LatestAttemptID {
		return true
	}
	p := item.ProviderIntegration
	return p != nil && p.FeatureID == f.ID && p.Attempt == item.LatestAttemptID
}

func (s *Store) Features(ctx context.Context, project string) ([]Feature, error) {
	return jsonmetadata.Query[Feature](ctx, s.DB, `SELECT metadata FROM features WHERE project_id=$1 ORDER BY id`, project)
}

func (s *Store) Feature(ctx context.Context, project, id string) (Feature, error) {
	return jsonmetadata.Get[Feature](ctx, s.DB, `SELECT metadata FROM features WHERE project_id=$1 AND id=$2`, project, id)
}

func (s *Store) WorkFeature(ctx context.Context, project, id string) (Feature, error) {
	return jsonmetadata.Get[Feature](ctx, s.DB, `SELECT f.metadata FROM features f JOIN feature_work w ON f.project_id=w.project_id AND f.id=w.feature_id WHERE f.project_id=$1 AND w.work_id=$2`, project, id)
}

var ErrFeatureConflict = errors.New("feature changed")
var ErrFeatureSize = errors.New("feature record full")

// Retain the two file lists needed for the next comparison. A large review
// must never displace the decisions or revisions that authorize integration.
func (f *Feature) metadata() ([]byte, error) {
	const limit = 512 << 10
	for i := 0; i+1 < len(f.Previous); i++ {
		f.Previous[i].Evidence = nil
	}
	data, err := json.Marshal(f)
	if len(data) > limit && len(f.Previous) > 0 {
		f.Previous[len(f.Previous)-1].Evidence = nil
		data, err = json.Marshal(f)
	}
	if len(data) > limit && f.Snapshot != nil {
		f.Snapshot.Evidence = nil
		data, err = json.Marshal(f)
	}
	if len(data) > limit {
		return nil, ErrFeatureSize
	}
	return data, err
}

// SaveFeature claims each linked checkout once. Creating an implementation
// task and adding it to the feature must commit or roll back together.
func (s *Store) SaveFeature(ctx context.Context, f *Feature, task *shared.BoardCreate, controller string) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if task != nil {
		item, created, err := s.createPlannedTaskTx(ctx, tx, *task, controller, nil, f.UpdatedAt)
		if err != nil {
			return err
		}
		if !created {
			return ErrFeatureConflict
		}
		f.WorkIDs = append(f.WorkIDs, item.ID)
	}
	if err := saveFeatureTx(ctx, tx, f); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM feature_work WHERE project_id=$1 AND feature_id=$2`, f.ProjectID, f.ID); err != nil {
		return err
	}
	for _, id := range f.WorkIDs {
		res, err := tx.ExecContext(ctx, `INSERT INTO feature_work(project_id,feature_id,work_id) SELECT $1,$2,id FROM work_items WHERE project_id=$1 AND id=$3 ON CONFLICT DO NOTHING`, f.ProjectID, f.ID, id)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil || n != 1 {
			return ErrFeatureConflict
		}
	}
	return tx.Commit()
}

// saveFeatureTx writes the next revision. Only SaveFeature may change the
// linked task set. Provider completion must retain the exact existing links.
func saveFeatureTx(ctx context.Context, tx *sql.Tx, f *Feature) error {
	f.Revision++
	data, err := f.metadata()
	if err != nil {
		return err
	}
	var res sql.Result
	if f.Revision == 1 {
		res, err = tx.ExecContext(ctx, `INSERT INTO features(project_id,id,revision,metadata) VALUES($1,$2,1,$3) ON CONFLICT DO NOTHING`, f.ProjectID, f.ID, string(data))
	} else {
		res, err = tx.ExecContext(ctx, `UPDATE features SET revision=revision+1,metadata=$3 WHERE project_id=$1 AND id=$2 AND revision=$4`, f.ProjectID, f.ID, string(data), f.Revision-1)
	}
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n != 1 {
		return ErrFeatureConflict
	}
	return nil
}

// SaveProviderIntegration records a provider delivery verified by the caller.
// Every task and its current attempt must still belong to that candidate. The
// provider receipt is independent of the local approval and merge history.
func (s *Store) SaveProviderIntegration(ctx context.Context, f *Feature, actor string) error {
	if f == nil || actor == "" || f.Revision < 1 || f.Stage != "integrated" || f.Snapshot == nil ||
		len(f.Snapshot.Landed) == 0 || len(f.Snapshot.Attempts) != len(f.WorkIDs) ||
		len(f.History) == 0 || f.History[len(f.History)-1].Action != "provider_integration" {
		return ErrFeatureConflict
	}
	query := shared.FeatureCandidateQuery{WorkIDs: f.WorkIDs, Landed: f.Snapshot.Landed}
	if !query.Valid() {
		return ErrFeatureConflict
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// metadata may trim evidence. Retain the caller's copy on rollback.
	next, snapshot := *f, *f.Snapshot
	next.Snapshot, next.Previous = &snapshot, slices.Clone(f.Previous)
	if err := saveFeatureTx(ctx, tx, &next); err != nil {
		return err
	}
	var count int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM feature_work WHERE project_id=$1 AND feature_id=$2`, f.ProjectID, f.ID).Scan(&count); err != nil {
		return err
	}
	if count != len(f.WorkIDs) {
		return ErrFeatureConflict
	}
	for _, id := range f.WorkIDs {
		if err := completeProviderTask(ctx, tx, f, id, actor); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	*f = next
	return nil
}

func completeProviderTask(ctx context.Context, tx *sql.Tx, f *Feature, id, actor string) error {
	attemptID := f.Snapshot.Attempts[id]
	var beforeItem, beforeAttempt string
	err := tx.QueryRowContext(ctx, `SELECT w.metadata,a.metadata FROM feature_work f
		JOIN work_items w ON w.project_id=f.project_id AND w.id=f.work_id
		JOIN work_attempts a ON a.project_id=w.project_id AND a.work_item_id=w.id
		WHERE f.project_id=$1 AND f.feature_id=$2 AND w.id=$3 AND a.id=$4
		AND NOT EXISTS (SELECT 1 FROM work_attempts active WHERE active.work_item_id=w.id AND active.active_workspace IS NOT NULL)`,
		f.ProjectID, f.ID, id, attemptID).Scan(&beforeItem, &beforeAttempt)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrFeatureConflict
	}
	if err != nil {
		return err
	}
	var item shared.WorkItem
	var attempt shared.WorkAttempt
	if err := json.Unmarshal([]byte(beforeItem), &item); err != nil {
		return err
	}
	if err := json.Unmarshal([]byte(beforeAttempt), &attempt); err != nil {
		return err
	}
	if item.ProjectID != f.ProjectID || item.ID != id || item.FileSpace != "worktree" ||
		item.LatestAttemptID != attemptID || attemptID == "" || attempt.ID != attemptID || attempt.WorkItemID != id ||
		attempt.FileSpace != "worktree" {
		return ErrFeatureConflict
	}
	if f.Snapshot.Versions[id] == "" && f.TaskIntegrated(item) {
		return nil
	}
	if item.State != "awaiting_review" || attempt.State != "awaiting_review" || item.ProviderIntegration != nil ||
		(item.Approval != nil && item.Approval.IntegratedAt != nil) {
		return ErrFeatureConflict
	}
	item.State, item.Approval, item.UpdatedAt = "completed", nil, f.UpdatedAt
	item.ProviderIntegration = &shared.ProviderIntegration{Attempt: attempt.ID, FeatureID: f.ID, At: f.UpdatedAt, Actor: actor}
	attempt.ReviewState, attempt.ReviewedBy, attempt.UpdatedAt = "accepted", actor, f.UpdatedAt

	// Compare both raw records so a concurrent handoff or dispatch cannot be lost.
	write := func(update string, value any, key, before string) error {
		data, err := json.Marshal(value)
		if err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, update, string(data), f.ProjectID, key, before)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil || n != 1 {
			return ErrFeatureConflict
		}
		return nil
	}
	if err := write(`UPDATE work_items SET metadata=$1 WHERE project_id=$2 AND id=$3 AND metadata=$4`, item, id, beforeItem); err != nil {
		return err
	}
	return write(`UPDATE work_attempts SET metadata=$1 WHERE project_id=$2 AND id=$3 AND metadata=$4 AND active_workspace IS NULL`, attempt, attemptID, beforeAttempt)
}

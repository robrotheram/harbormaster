package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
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
}
type Feature struct {
	Briefs   []FeatureBrief    `json:"briefs,omitempty"`
	Previous []FeatureSnapshot `json:"previous,omitempty"`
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
	f.Revision++
	data, err := json.Marshal(f)
	if err != nil {
		return err
	}
	if len(data) > 512<<10 {
		return ErrFeatureSize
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
	if _, err = tx.ExecContext(ctx, `DELETE FROM feature_work WHERE project_id=$1 AND feature_id=$2`, f.ProjectID, f.ID); err != nil {
		return err
	}
	for _, id := range f.WorkIDs {
		res, err = tx.ExecContext(ctx, `INSERT INTO feature_work(project_id,feature_id,work_id) SELECT $1,$2,id FROM work_items WHERE project_id=$1 AND id=$3 ON CONFLICT DO NOTHING`, f.ProjectID, f.ID, id)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil || n != 1 {
			return ErrFeatureConflict
		}
	}
	return tx.Commit()
}

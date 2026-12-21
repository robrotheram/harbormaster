package store

import (
	"context"
	"database/sql"
	"encoding/json"

	"agent-workbench/internal/shared"
)

func migrateFeatureDesignThreads(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, "ALTER TABLE design_threads ADD COLUMN feature_id TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	// Archiving retains the link. Only deletion makes room for a new thread.
	_, err := tx.ExecContext(ctx, `CREATE UNIQUE INDEX design_thread_feature ON design_threads(project_id,owner_id,feature_id)
		WHERE feature_id<>'' AND state<>'deleted'`)
	return err
}

// Resolve the canonical thread under the room's write lock. A feature must
// exist in this project even when the supplied ID is a retry from another tab.
func featureDesignThread(ctx context.Context, tx *sql.Tx, project, actor, feature string) (DesignThread, error) {
	t := DesignThread{FeatureID: feature}
	var metadata string
	err := tx.QueryRowContext(ctx, `SELECT f.metadata,COALESCE(t.id,''),COALESCE(t.display_title,t.title,''),COALESCE(t.state='archived',false)
		FROM features f LEFT JOIN design_threads t
			ON t.project_id=f.project_id AND t.feature_id=f.id AND t.owner_id=$3 AND t.state<>'deleted'
		WHERE f.project_id=$1 AND f.id=$2`, project, feature, actor).Scan(&metadata, &t.ID, &t.Title, &t.Archived)
	if err != nil || t.ID != "" {
		return t, err
	}
	var brief FeatureBrief
	if err := json.Unmarshal([]byte(metadata), &brief); err != nil {
		return t, err
	}
	t.Title = designQuestionTitle(brief.Title)
	if t.Title == "" {
		t.Title = "Feature discussion"
	}
	return t, nil
}

// FeatureTaskStatus is the public subset a feature discussion can use. Only
// the published board title may identify work, never an instruction or path.
type FeatureTaskStatus struct {
	Number           int
	Title            string
	State            string
	YouControl       bool
	YouReview        bool
	OpenReview       bool
	CandidateChanged bool
}

func (s *Store) FeatureTaskStatuses(ctx context.Context, f Feature, viewer string) ([]FeatureTaskStatus, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT w.metadata,COALESCE(b.metadata,''),COALESCE(r.number,0)
		FROM feature_work f JOIN work_items w ON w.project_id=f.project_id AND w.id=f.work_id
		LEFT JOIN board_items b ON b.project_id=w.project_id AND b.id=w.id
		LEFT JOIN work_references r ON r.project_id=w.project_id AND r.work_id=w.id
		WHERE f.project_id=$1 AND f.feature_id=$2 ORDER BY r.number,w.id`, f.ProjectID, f.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var tasks []FeatureTaskStatus
	for rows.Next() {
		var rawWork, rawBoard string
		var task FeatureTaskStatus
		if err := rows.Scan(&rawWork, &rawBoard, &task.Number); err != nil {
			return nil, err
		}
		var work shared.WorkItem
		if err := json.Unmarshal([]byte(rawWork), &work); err != nil {
			return nil, err
		}
		// An unstarted personal draft is not a published task.
		if rawBoard == "" && work.LatestAttemptID == "" {
			continue
		}
		task.State = work.State
		task.YouControl = work.ControllerID == viewer
		task.OpenReview = work.ReviewerID == ""
		task.YouReview = !task.OpenReview && work.ReviewerID == viewer
		if f.Snapshot != nil {
			integrated := work.State == "completed" && work.Approval != nil && work.Approval.IntegratedAt != nil
			task.CandidateChanged = work.LatestAttemptID == "" || work.LatestAttemptID != f.Snapshot.Attempts[work.ID] ||
				(work.State != "awaiting_review" && !integrated)
		}
		if rawBoard != "" {
			var board struct{ Title string }
			if err := json.Unmarshal([]byte(rawBoard), &board); err != nil {
				return nil, err
			}
			task.Title = board.Title
		}
		tasks = append(tasks, task)
	}
	return tasks, rows.Err()
}

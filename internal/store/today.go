package store

import (
	"context"
	"database/sql"
	"encoding/json"

	"agent-workbench/internal/shared"
)

// TodayWork reads the planning fields used by Today and Matrix. Unlike
// BoardItems it must not allocate missing ticket numbers during a refresh.
type TodayWork struct {
	Work               shared.WorkItem
	Board              BoardItem
	Published          bool
	Pinned             bool
	SpaceID, SpaceName string
}

const todayWorkFrom = `
 FROM work_items w
 LEFT JOIN board_items b ON b.project_id=w.project_id AND b.id=w.id
 LEFT JOIN work_references r ON r.project_id=w.project_id AND r.work_id=w.id`

func (s *Store) TodayWork(ctx context.Context, project string) ([]TodayWork, error) {
	return scanTodayWork(s.DB.QueryContext(ctx, `SELECT w.metadata, b.metadata, COALESCE(r.number,0), '', '', FALSE`+todayWorkFrom+`
 WHERE w.project_id=$1 ORDER BY w.id`, project))
}

const dashboardProjects = `
 WHERE NOT EXISTS (SELECT 1 FROM deleted_resources WHERE kind='project' AND id=p.id)
 AND (EXISTS (SELECT 1 FROM project_members m WHERE m.project_id=p.id AND m.user_id=$1 AND m.status='active') OR $2)`

// Read membership, controller and private workspace associations in one
// snapshot. The caller still checks ownership of each thread before display.
func (s *Store) DashboardWork(ctx context.Context, actor string, admin bool) ([]TodayWork, error) {
	return scanTodayWork(s.DB.QueryContext(ctx, `SELECT w.metadata, b.metadata, COALESCE(r.number,0),
 COALESCE(s.id,''), COALESCE(s.name,''), EXISTS (
 SELECT 1 FROM conversation_pins c WHERE c.project_id=w.project_id AND c.user_id=$1 AND c.thread_key='work:'||w.id)`+todayWorkFrom+`
 JOIN projects p ON p.id=w.project_id
 LEFT JOIN build_space_work a ON a.project_id=w.project_id AND a.work_id=w.id AND a.user_id=$1
 LEFT JOIN build_spaces s ON s.project_id=a.project_id AND s.user_id=a.user_id AND s.id=a.space_id`+dashboardProjects+`
 ORDER BY w.id`, actor, admin))
}

func scanTodayWork(rows *sql.Rows, err error) ([]TodayWork, error) {
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []TodayWork
	for rows.Next() {
		var raw, board []byte
		var item TodayWork
		if err := rows.Scan(&raw, &board, &item.Board.Number, &item.SpaceID, &item.SpaceName, &item.Pinned); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(raw, &item.Work); err != nil {
			return nil, err
		}
		if board != nil {
			var fields struct {
				Title, Stage, Owner string
				OwnerID             string `json:"owner_id"`
				ExecutionState      string `json:"execution_state"`
				Description         *string
			}
			if err := json.Unmarshal(board, &fields); err != nil {
				return nil, err
			}
			item.Board.Title, item.Board.Stage = fields.Title, fields.Stage
			item.Board.OwnerID, item.Board.Owner = fields.OwnerID, fields.Owner
			item.Board.ExecutionState, item.Board.Description = fields.ExecutionState, fields.Description
			item.Published = true
		}
		result = append(result, item)
	}
	return result, rows.Err()
}

type DashboardDesignThread struct {
	ProjectID string `json:"project_id"`
	ID        string `json:"id"`
	Title     string `json:"title"`
	Pinned    bool   `json:"pinned,omitempty"`
}

// DashboardDesignThreads reads the viewer's index across projects in one query.
// The implicit main thread uses the public empty ID. Include it only if it
// has content or the viewer has explicitly pinned it, even for the operator.
func (s *Store) DashboardDesignThreads(ctx context.Context, actor string, admin bool) ([]DashboardDesignThread, error) {
	if actor == "" {
		return nil, ErrNotFound
	}
	rows, err := s.DB.QueryContext(ctx, `WITH visible AS (
 SELECT p.id FROM projects p`+dashboardProjects+`
), threads(project_id,id,title,rev) AS (
 SELECT t.project_id, t.id, `+designThreadTitle+`,
 COALESCE((SELECT MAX(revision) FROM design_turns d WHERE d.project_id=t.project_id AND d.thread_id=t.id), t.created_revision)
 FROM design_threads t JOIN visible v ON v.id=t.project_id
 WHERE t.owner_id=$1 AND t.state='active' AND t.id<>$3
 UNION ALL
 SELECT v.id, '', 'Main conversation',
 COALESCE((SELECT MAX(revision) FROM design_turns d WHERE d.project_id=v.id AND d.thread_id=$3),0)
 FROM visible v
 WHERE EXISTS (SELECT 1 FROM conversation_pins c WHERE c.project_id=v.id AND c.user_id=$1 AND c.thread_key='design:')
 OR (($3='' OR EXISTS (SELECT 1 FROM design_threads t WHERE t.project_id=v.id AND t.id=$3 AND t.owner_id=$1 AND t.state='active'))
 AND (EXISTS (SELECT 1 FROM design_turns d WHERE d.project_id=v.id AND d.thread_id=$3)
 OR EXISTS (SELECT 1 FROM design_tickets d WHERE d.project_id=v.id AND d.thread_id=$3)
 OR EXISTS (SELECT 1 FROM design_ticket_comments d WHERE d.project_id=v.id AND d.thread_id=$3)))
)
SELECT t.project_id, t.id, t.title, c.thread_key IS NOT NULL
 FROM threads t LEFT JOIN conversation_pins c
 ON c.project_id=t.project_id AND c.user_id=$1 AND c.thread_key='design:'||t.id
 ORDER BY t.project_id,t.rev DESC,t.id`, actor, admin, mainDesignID(actor))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	threads := []DashboardDesignThread{}
	for rows.Next() {
		var t DashboardDesignThread
		if err := rows.Scan(&t.ProjectID, &t.ID, &t.Title, &t.Pinned); err != nil {
			return nil, err
		}
		if !personalMain(t.ID) {
			threads = append(threads, t)
		}
	}
	return threads, rows.Err()
}

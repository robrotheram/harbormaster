package store

import (
	"context"
	"encoding/json"

	"agent-workbench/internal/shared"
)

// TodayWork reads the planning fields used by Today and Matrix. Unlike
// BoardItems it must not allocate missing ticket numbers during a refresh.
type TodayWork struct {
	Work      shared.WorkItem
	Board     BoardItem
	Published bool
}

func (s *Store) TodayWork(ctx context.Context, project string) ([]TodayWork, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT w.metadata, b.metadata, COALESCE(r.number,0)
 FROM work_items w
 LEFT JOIN board_items b ON b.project_id=w.project_id AND b.id=w.id
 LEFT JOIN work_references r ON r.project_id=w.project_id AND r.work_id=w.id
 WHERE w.project_id=$1 ORDER BY w.id`, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []TodayWork
	for rows.Next() {
		var raw, board []byte
		var item TodayWork
		if err := rows.Scan(&raw, &board, &item.Board.Number); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(raw, &item.Work); err != nil {
			return nil, err
		}
		if board != nil {
			var fields struct {
				Title, Stage   string
				ExecutionState string `json:"execution_state"`
				Description    *string
			}
			if err := json.Unmarshal(board, &fields); err != nil {
				return nil, err
			}
			item.Board.Title, item.Board.Stage = fields.Title, fields.Stage
			item.Board.ExecutionState, item.Board.Description = fields.ExecutionState, fields.Description
			item.Published = true
		}
		result = append(result, item)
	}
	return result, rows.Err()
}

package store

import (
	"context"
	"database/sql"
)

func migrateConversationPins(ctx context.Context, tx *sql.Tx) error {
	// WorkItemsPage seeks within one project in immutable ID order.
	if _, err := tx.ExecContext(ctx, "CREATE INDEX work_items_by_project_id ON work_items(project_id,id)"); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `CREATE TABLE conversation_pins (
		project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
		user_id TEXT NOT NULL,
		thread_key TEXT NOT NULL,
		PRIMARY KEY(project_id,user_id,thread_key)
	)`)
	return err
}

func (s *Store) ConversationPins(ctx context.Context, project, user string) ([]string, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT thread_key FROM conversation_pins
		WHERE project_id=$1 AND user_id=$2 ORDER BY thread_key`, project, user)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	pins := []string{}
	for rows.Next() {
		var key string
		if err = rows.Scan(&key); err != nil {
			return nil, err
		}
		pins = append(pins, key)
	}
	return pins, rows.Err()
}

// A pin is one row so concurrent changes to different conversations do not
// replace each other. A repeated pin succeeds only while its thread exists.
func (s *Store) SetConversationPin(ctx context.Context, project, user, kind, id string, pinned bool) error {
	key := kind + ":" + id
	if !pinned {
		_, err := s.DB.ExecContext(ctx, `DELETE FROM conversation_pins
			WHERE project_id=$1 AND user_id=$2 AND thread_key=$3`, project, user, key)
		return err
	}
	result, err := s.DB.ExecContext(ctx, `INSERT INTO conversation_pins(project_id,user_id,thread_key)
		SELECT $1,$2,$3 WHERE NOT EXISTS (SELECT 1 FROM deleted_resources WHERE kind='project' AND id=$1)
		AND ($3='design:'
			OR ($4='design' AND EXISTS (SELECT 1 FROM design_threads WHERE project_id=$1 AND id=$5 AND owner_id=$2 AND state<>'deleted'))
			OR ($4='work' AND EXISTS (SELECT 1 FROM work_items WHERE project_id=$1 AND id=$5)))
		ON CONFLICT(project_id,user_id,thread_key) DO UPDATE SET thread_key=excluded.thread_key`, project, user, key, kind, id)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n == 0 {
		return ErrNotFound
	}
	return err
}

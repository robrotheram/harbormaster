package store

import "context"

// Allocate missing references in first-seen order under one project lock.
// Another API process may have numbered some cards since the board read.
func (s *Store) allocateWorkReferences(ctx context.Context, requested string, args []any, items []BoardItem) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `UPDATE projects SET metadata=metadata WHERE id=$1`, args[0]); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, requested+`
		INSERT INTO work_references(project_id,work_id,number)
		SELECT $1, w.id, (SELECT COALESCE(MAX(number),0) FROM work_references WHERE project_id=$1)
		                 + ROW_NUMBER() OVER (ORDER BY MIN(w.pos))
		FROM requested w LEFT JOIN work_references r ON r.project_id=$1 AND r.work_id=w.id
		WHERE r.work_id IS NULL GROUP BY w.id`, args...); err != nil {
		return err
	}
	rows, err := tx.QueryContext(ctx, requested+`
		SELECT w.pos, r.number FROM requested w
		JOIN work_references r ON r.project_id=$1 AND r.work_id=w.id`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var i, number int
		if err := rows.Scan(&i, &number); err != nil {
			return err
		}
		items[i].Number = number
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return tx.Commit()
}

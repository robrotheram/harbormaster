package store

import (
	"context"
	"database/sql"
	"encoding/json"

	"agent-workbench/internal/shared"
)

func migrateDesignNotes(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `CREATE TABLE design_notes (
		project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
		id TEXT NOT NULL, version INTEGER NOT NULL, author TEXT NOT NULL,
		body TEXT NOT NULL, point TEXT NOT NULL, PRIMARY KEY(project_id,id))`)
	return err
}

func migrateDesignNoteLabels(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, "ALTER TABLE design_notes ADD COLUMN label_point TEXT")
	return err
}

const defaultNoteColor = "#f3c969"

func migrateDesignNoteColors(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, "ALTER TABLE design_notes ADD COLUMN color TEXT NOT NULL DEFAULT '"+defaultNoteColor+"'")
	return err
}

func (s *Store) DesignNotes(ctx context.Context, project string) ([]shared.BoardNote, error) {
	rows, err := s.DB.QueryContext(ctx, "SELECT id, version, author, body, point, label_point, color, diagram_id FROM design_notes WHERE project_id=$1 ORDER BY id", project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	notes := []shared.BoardNote{}
	for rows.Next() {
		var n shared.BoardNote
		var point string
		var label sql.NullString
		if err := rows.Scan(&n.ID, &n.Version, &n.Author, &n.Text, &point, &label, &n.Color, &n.DiagramID); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(point), &n.Point); err != nil {
			return nil, err
		}
		if label.Valid {
			if err := json.Unmarshal([]byte(label.String), &n.LabelPoint); err != nil {
				return nil, err
			}
		}
		notes = append(notes, n)
	}
	return notes, rows.Err()
}

func noteCoordinate[T shared.BoardPoint | shared.BoardLabelPoint](point *T) (any, error) {
	if point == nil {
		return nil, nil
	}
	data, err := json.Marshal(point)
	return string(data), err
}

// A single version check protects text, position and arrow changes.
func (s *Store) SaveDesignNote(ctx context.Context, project, author string, n shared.BoardNoteEdit) (bool, error) {
	point, err := noteCoordinate(n.Point)
	if err != nil {
		return false, err
	}
	label, err := noteCoordinate(n.LabelPoint)
	if err != nil {
		return false, err
	}
	var result sql.Result
	switch {
	case n.Remove:
		result, err = s.DB.ExecContext(ctx, "DELETE FROM design_notes WHERE project_id=$1 AND id=$2 AND version=$3 AND diagram_id=$4", project, n.ID, n.Version, n.DiagramID)
	case n.Version == 0:
		color := defaultNoteColor
		if n.Color != nil {
			color = *n.Color
		}
		// Serialize creation with diagram deletion so a racing note cannot outlive its drawing.
		tx, err := s.DB.BeginTx(ctx, nil)
		if err != nil {
			return false, err
		}
		defer tx.Rollback()
		var overview string
		err = tx.QueryRowContext(ctx, `INSERT INTO design_rooms(project_id,revision,scene) VALUES($1,0,'[]') ON CONFLICT(project_id) DO UPDATE SET revision=design_rooms.revision RETURNING overview_title`, project).Scan(&overview)
		if err != nil {
			return false, err
		}
		if n.DiagramID == "" && overview == "" {
			return false, nil
		}
		result, err = tx.ExecContext(ctx, `INSERT INTO design_notes(project_id,id,version,author,body,point,label_point,color,diagram_id) SELECT $1,$2,1,$3,$4,$5,$6,$7,$8 WHERE $8='' OR EXISTS(SELECT 1 FROM design_views WHERE project_id=$1 AND id=$8) ON CONFLICT DO NOTHING`, project, n.ID, author, n.Text, point, label, color, n.DiagramID)
		if err != nil {
			return false, err
		}
		if err = tx.Commit(); err != nil {
			return false, err
		}
	default:
		result, err = s.DB.ExecContext(ctx, `UPDATE design_notes SET version=version+1, body=COALESCE($4,body), point=COALESCE($5,point), label_point=COALESCE($6,label_point), color=COALESCE($7,color) WHERE project_id=$1 AND id=$2 AND version=$3 AND diagram_id=$8`, project, n.ID, n.Version, n.Text, point, label, n.Color, n.DiagramID)
	}
	if err != nil {
		return false, err
	}
	rows, err := result.RowsAffected()
	return rows == 1, err
}

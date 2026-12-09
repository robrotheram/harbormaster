package store

import (
	"context"
	"database/sql"

	"agent-workbench/internal/shared"
)

type DesignView struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Source string `json:"source"`
}

func migrateDesignViews(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, `CREATE TABLE design_views(project_id TEXT NOT NULL REFERENCES design_rooms(project_id) ON DELETE CASCADE,id TEXT NOT NULL,title TEXT NOT NULL,source TEXT NOT NULL,created_revision INTEGER NOT NULL,position INTEGER NOT NULL,PRIMARY KEY(project_id,id))`); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `ALTER TABLE design_notes ADD COLUMN diagram_id TEXT NOT NULL DEFAULT ''`)
	return err
}

func (s *Store) designViews(ctx context.Context, project string) ([]DesignView, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT id,title,source FROM design_views WHERE project_id=$1 ORDER BY created_revision,position,id`, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var views []DesignView
	for rows.Next() {
		var v DesignView
		if err = rows.Scan(&v.ID, &v.Title, &v.Source); err != nil {
			return nil, err
		}
		views = append(views, v)
	}
	return views, rows.Err()
}

func insertDesignView(ctx context.Context, tx *sql.Tx, project, title, source string, revision, position int) (string, error) {
	id := shared.NewID("diagram_")
	_, err := tx.ExecContext(ctx, `INSERT INTO design_views(project_id,id,title,source,created_revision,position) VALUES($1,$2,$3,$4,$5,$6)`, project, id, title, source, revision, position)
	return id, err
}

func updateDesignView(ctx context.Context, tx *sql.Tx, project, id, source string) error {
	var updated string
	return tx.QueryRowContext(ctx, `UPDATE design_views SET source=$3 WHERE project_id=$1 AND id=$2 RETURNING id`, project, id, source).Scan(&updated)
}

func migrateOverviewTitle(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, "ALTER TABLE design_rooms ADD COLUMN overview_title TEXT NOT NULL DEFAULT 'Overview'")
	return err
}

func (s *Store) SaveDesignView(ctx context.Context, project string, base int, id, title, source string) (string, error) {
	err := s.changeDesignView(ctx, project, base, func(tx *sql.Tx, revision int) error {
		if id != "" {
			return updateDesignView(ctx, tx, project, id, source)
		}
		var err error
		id, err = insertDesignView(ctx, tx, project, title, source, revision, 0)
		return err
	})
	return id, err
}

func (s *Store) RenameDesignView(ctx context.Context, project string, base int, id, title string) error {
	return s.changeDesignView(ctx, project, base, func(tx *sql.Tx, _ int) error {
		if id == "" {
			var updated string
			return tx.QueryRowContext(ctx, "UPDATE design_rooms SET overview_title=$2 WHERE project_id=$1 AND overview_title<>'' RETURNING project_id", project, title).Scan(&updated)
		}
		var updated string
		return tx.QueryRowContext(ctx, "UPDATE design_views SET title=$3 WHERE project_id=$1 AND id=$2 RETURNING id", project, id, title).Scan(&updated)
	})
}

func (s *Store) DeleteDesignView(ctx context.Context, project string, base int, id string) error {
	return s.changeDesignView(ctx, project, base, func(tx *sql.Tx, _ int) error {
		var removed string
		var err error
		if id == "" {
			// A retired overview never reuses its legacy document reference. Later drawings have named view IDs.
			err = tx.QueryRowContext(ctx, `UPDATE design_rooms SET scene='[]', architecture='null', overview_title='' WHERE project_id=$1 AND overview_title<>'' RETURNING project_id`, project).Scan(&removed)
		} else {
			err = tx.QueryRowContext(ctx, "DELETE FROM design_views WHERE project_id=$1 AND id=$2 RETURNING id", project, id).Scan(&removed)
		}
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "DELETE FROM design_notes WHERE project_id=$1 AND diagram_id=$2", project, id)
		return err
	})
}

// Commit the edit and the revision that notifies room subscribers together.
func (s *Store) changeDesignView(ctx context.Context, project string, base int, change func(*sql.Tx, int) error) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if base == 0 {
		if _, err = tx.ExecContext(ctx, `INSERT INTO design_rooms(project_id,revision,scene) VALUES($1,0,'[]') ON CONFLICT DO NOTHING`, project); err != nil {
			return err
		}
	}
	var revision int
	if err = tx.QueryRowContext(ctx, `UPDATE design_rooms SET revision=revision+1 WHERE project_id=$1 AND revision=$2 RETURNING revision`, project, base).Scan(&revision); err != nil {
		return err
	}
	if err = change(tx, revision); err != nil {
		return err
	}
	return tx.Commit()
}

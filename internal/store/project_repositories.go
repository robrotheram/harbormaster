package store

import (
	"context"
	"database/sql"
	"encoding/json"

	"agent-workbench/internal/jsonmetadata"
)

func migrateProjectRepositories(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `CREATE TABLE project_repositories (
		project_id TEXT NOT NULL REFERENCES projects(id),
		connection_id TEXT NOT NULL REFERENCES forge_connections(id) ON DELETE CASCADE,
		PRIMARY KEY(project_id,connection_id))`)
	return err
}

func (s *Store) ProjectRepositories(ctx context.Context, project string) ([]ForgeConnection, error) {
	return jsonmetadata.Query[ForgeConnection](ctx, s.DB, `SELECT f.metadata FROM project_repositories r
		JOIN forge_connections f ON f.id=r.connection_id WHERE r.project_id=$1 ORDER BY f.id`, project)
}

func (s *Store) ProjectRepository(ctx context.Context, project, id string) (ForgeConnection, error) {
	var conn ForgeConnection
	var raw string
	err := s.DB.QueryRowContext(ctx, `SELECT f.metadata FROM project_repositories r JOIN forge_connections f
		ON f.id=r.connection_id WHERE r.project_id=$1 AND r.connection_id=$2`, project, id).Scan(&raw)
	if err == nil {
		err = json.Unmarshal([]byte(raw), &conn)
	}
	return conn, err
}

func (s *Store) SetProjectRepository(ctx context.Context, project, id string, enabled bool) error {
	if !enabled {
		_, err := s.DB.ExecContext(ctx, `DELETE FROM project_repositories WHERE project_id=$1 AND connection_id=$2`, project, id)
		return err
	}
	var found string
	err := s.DB.QueryRowContext(ctx, `SELECT id FROM forge_connections WHERE id=$1`, id).Scan(&found)
	if err != nil {
		return err
	}
	_, err = s.DB.ExecContext(ctx, `INSERT INTO project_repositories (project_id,connection_id) VALUES($1,$2) ON CONFLICT DO NOTHING`, project, found)
	return err
}

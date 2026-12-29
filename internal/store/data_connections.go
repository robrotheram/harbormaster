package store

import (
	"context"
	"database/sql"
)

func migrateDataConnections(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `CREATE TABLE data_connections(
 project_id TEXT NOT NULL,owner TEXT NOT NULL,id TEXT NOT NULL,
 name TEXT NOT NULL,kind TEXT NOT NULL,credential TEXT NOT NULL,
 PRIMARY KEY(project_id,owner,id))`)
	return err
}

type DataConnection struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Kind       string `json:"kind"`
	Credential string `json:"-"`
}

func (s *Store) DataConnections(ctx context.Context, project, owner string) ([]DataConnection, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT id,name,kind FROM data_connections WHERE project_id=$1 AND owner=$2 ORDER BY name,id`, project, owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []DataConnection
	for rows.Next() {
		var item DataConnection
		if err := rows.Scan(&item.ID, &item.Name, &item.Kind); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Store) DataConnection(ctx context.Context, project, owner, id string) (DataConnection, error) {
	var c DataConnection
	err := s.DB.QueryRowContext(ctx, `SELECT id,name,kind,credential FROM data_connections WHERE project_id=$1 AND owner=$2 AND id=$3`, project, owner, id).Scan(&c.ID, &c.Name, &c.Kind, &c.Credential)
	if err == sql.ErrNoRows {
		return DataConnection{}, nil
	}
	return c, err
}

func (s *Store) SaveDataConnection(ctx context.Context, project, owner string, c DataConnection, create bool) (bool, error) {
	if create {
		_, err := s.DB.ExecContext(ctx, `INSERT INTO data_connections(project_id,owner,id,name,kind,credential) VALUES($1,$2,$3,$4,$5,$6)`, project, owner, c.ID, c.Name, c.Kind, c.Credential)
		return err == nil, err
	}
	res, err := s.DB.ExecContext(ctx, `UPDATE data_connections SET name=$4,credential=$5 WHERE project_id=$1 AND owner=$2 AND id=$3 AND kind=$6`, project, owner, c.ID, c.Name, c.Credential, c.Kind)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

func (s *Store) DeleteDataConnection(ctx context.Context, project, owner, id string) (bool, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `DELETE FROM dataset_connections WHERE project_id=$1 AND owner=$2 AND source_id=$3`, project, owner, id); err != nil {
		return false, err
	}
	res, err := tx.ExecContext(ctx, `DELETE FROM data_connections WHERE project_id=$1 AND owner=$2 AND id=$3`, project, owner, id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	return n == 1, tx.Commit()
}

func migrateDatasetConnections(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `CREATE TABLE dataset_connections(
 project_id TEXT NOT NULL, owner TEXT NOT NULL, dataset_id TEXT NOT NULL, source_id TEXT NOT NULL,
 PRIMARY KEY(project_id,owner,dataset_id),
 FOREIGN KEY(project_id,owner,source_id) REFERENCES data_connections(project_id,owner,id) ON DELETE CASCADE)`)
	return err
}

func (s *Store) LinkDataset(ctx context.Context, project, owner, dataset, source string) error {
	_, err := s.DB.ExecContext(ctx, `INSERT INTO dataset_connections(project_id,owner,dataset_id,source_id)
 SELECT project_id,owner,$3,id FROM data_connections WHERE project_id=$1 AND owner=$2 AND id=$4 AND kind='s3'`, project, owner, dataset, source)
	return err
}

func (s *Store) DatasetConnections(ctx context.Context, project, owner string) (map[string]string, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT dataset_id,source_id FROM dataset_connections WHERE project_id=$1 AND owner=$2`, project, owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	links := map[string]string{}
	for rows.Next() {
		var id, source string
		if err := rows.Scan(&id, &source); err != nil {
			return nil, err
		}
		links[id] = source
	}
	return links, rows.Err()
}

func (s *Store) UnlinkDataset(ctx context.Context, project, dataset string) error {
	_, err := s.DB.ExecContext(ctx, `DELETE FROM dataset_connections WHERE project_id=$1 AND dataset_id=$2`, project, dataset)
	return err
}

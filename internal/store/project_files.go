package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"agent-workbench/internal/shared"
)

var (
	ErrProjectFileConflict = errors.New("project file conflict")
	ErrProjectFileQuota    = errors.New("project file quota exceeded")
)

type ProjectFile struct {
	FileID  string `json:"file_id,omitempty"`
	Path    string `json:"path"`
	Name    string `json:"name"`
	Kind    string `json:"kind"`
	Version string `json:"version,omitempty"`
	Digest  string `json:"sha256,omitempty"`
	Size    int    `json:"size"`
}

func migrateProjectFiles(ctx context.Context, tx *sql.Tx) error {
	for _, stmt := range []string{
		`CREATE TABLE project_file_versions (
			project_id TEXT NOT NULL REFERENCES projects(id), version TEXT NOT NULL,
			path TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
			actor TEXT NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
			request_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
			base_version TEXT NOT NULL, source_worker TEXT NOT NULL, source_path TEXT NOT NULL,
			classification TEXT NOT NULL DEFAULT 'restricted',
			PRIMARY KEY(project_id, version), UNIQUE(project_id, actor, request_key))`,
		`CREATE TABLE project_file_entries (
			project_id TEXT NOT NULL REFERENCES projects(id), parent TEXT NOT NULL,
			name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('file','folder')), version TEXT,
			PRIMARY KEY(project_id, parent, name),
			FOREIGN KEY(project_id, version) REFERENCES project_file_versions(project_id, version))`,
	} {
		if _, err := tx.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}
	return nil
}

// An upload starts a new identity even when a deleted file used the same path.
// Reconstruct legacy chains once so reads never have to walk version history.
func migrateProjectFileIDs(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, "ALTER TABLE project_file_versions ADD COLUMN file_id TEXT NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `WITH RECURSIVE lineage(project_id, version, id) AS (
   SELECT project_id, version, 'file_' || version FROM project_file_versions WHERE base_version=''
   UNION ALL
   SELECT v.project_id,v.version,l.id FROM project_file_versions v
   JOIN lineage l ON l.project_id=v.project_id AND l.version=v.base_version
 ) UPDATE project_file_versions AS f SET file_id=l.id FROM lineage AS l
 WHERE l.project_id=f.project_id AND l.version=f.version`)
	return err
}

func (s *Store) ProjectFiles(ctx context.Context, project, folder, after string, limit int) ([]ProjectFile, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT e.name,e.kind,COALESCE(e.version,''),COALESCE(v.size,0),COALESCE(v.file_id,'')
		FROM project_file_entries e LEFT JOIN project_file_versions v ON v.project_id=e.project_id AND v.version=e.version
		WHERE e.project_id=$1 AND e.parent=$2 AND e.name>$3 ORDER BY e.name LIMIT $4`, project, folder, after, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	files := []ProjectFile{}
	for rows.Next() {
		var f ProjectFile
		if err := rows.Scan(&f.Name, &f.Kind, &f.Version, &f.Size, &f.FileID); err != nil {
			return nil, err
		}
		f.Path = f.Name
		if folder != "" {
			f.Path = folder + "/" + f.Name
		}
		files = append(files, f)
	}
	return files, rows.Err()
}

// ProjectFileTree lists the current version of each uploaded file in path order.
func (s *Store) ProjectFileTree(ctx context.Context, project, after string, limit int) ([]ProjectFile, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT v.path,e.name,e.version,v.size,v.file_id FROM project_file_entries e
		JOIN project_file_versions v ON v.project_id=e.project_id AND v.version=e.version
		WHERE e.project_id=$1 AND v.path>$2 ORDER BY v.path LIMIT $3`, project, after, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	files := []ProjectFile{}
	for rows.Next() {
		f := ProjectFile{Kind: "file"}
		if err := rows.Scan(&f.Path, &f.Name, &f.Version, &f.Size, &f.FileID); err != nil {
			return nil, err
		}
		files = append(files, f)
	}
	return files, rows.Err()
}

func (s *Store) ProjectFileVersion(ctx context.Context, project, version string) (ProjectFile, error) {
	var f ProjectFile
	f.Kind = "file"
	err := s.DB.QueryRowContext(ctx, `SELECT path,version,size,sha256,file_id FROM project_file_versions WHERE project_id=$1 AND version=$2`, project, version).Scan(&f.Path, &f.Version, &f.Size, &f.Digest, &f.FileID)
	_, f.Name = splitProjectFile(f.Path)
	return f, err
}

func (s *Store) ProjectFileReceipt(ctx context.Context, project, actor, key, fingerprint string) (ProjectFile, error) {
	var f ProjectFile
	var stored string
	f.Kind = "file"
	err := s.DB.QueryRowContext(ctx, `SELECT path,version,size,sha256,file_id,fingerprint FROM project_file_versions WHERE project_id=$1 AND actor=$2 AND request_key=$3`, project, actor, key).Scan(&f.Path, &f.Version, &f.Size, &f.Digest, &f.FileID, &stored)
	if err == nil && stored != fingerprint {
		return ProjectFile{}, ErrProjectFileConflict
	}
	_, f.Name = splitProjectFile(f.Path)
	return f, err
}

func splitProjectFile(path string) (string, string) {
	if i := strings.LastIndexByte(path, '/'); i >= 0 {
		return path[:i], path[i+1:]
	}
	return "", path
}

func (s *Store) SaveProjectFile(ctx context.Context, project, actor, key, fingerprint, base, sourceWorker, sourcePath string, f *ProjectFile) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var live string
	err = tx.QueryRowContext(ctx, `SELECT id FROM projects WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM deleted_resources WHERE kind='project' AND id=$1)`, project).Scan(&live)
	if err != nil {
		return err
	}
	var count, size int64
	if err = tx.QueryRowContext(ctx, `SELECT COUNT(*),COALESCE(SUM(size),0) FROM project_file_versions WHERE project_id=$1`, project).Scan(&count, &size); err != nil {
		return err
	}
	if count >= 10000 || size+int64(f.Size) > 1<<30 {
		return ErrProjectFileQuota
	}
	parent := ""
	parts := strings.Split(f.Path, "/")
	for _, name := range parts[:len(parts)-1] {
		if _, err = tx.ExecContext(ctx, `INSERT INTO project_file_entries(project_id,parent,name,kind) VALUES($1,$2,$3,'folder') ON CONFLICT DO NOTHING`, project, parent, name); err != nil {
			return err
		}
		var kind string
		if err = tx.QueryRowContext(ctx, `SELECT kind FROM project_file_entries WHERE project_id=$1 AND parent=$2 AND name=$3`, project, parent, name).Scan(&kind); err != nil {
			return err
		}
		if kind != "folder" {
			return ErrProjectFileConflict
		}
		if parent != "" {
			parent += "/"
		}
		parent += name
	}
	if base == "" {
		f.FileID = shared.NewID("file_")
	} else {
		err = tx.QueryRowContext(ctx, `SELECT file_id FROM project_file_versions WHERE project_id=$1 AND version=$2 AND path=$3`, project, base, f.Path).Scan(&f.FileID)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrProjectFileConflict
		}
		if err != nil {
			return err
		}
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO project_file_versions(project_id,version,path,size,sha256,actor,request_key,fingerprint,base_version,source_worker,source_path,file_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, project, f.Version, f.Path, f.Size, f.Digest, actor, key, fingerprint, base, sourceWorker, sourcePath, f.FileID); err != nil {
		return err
	}
	var result sql.Result
	if base == "" {
		result, err = tx.ExecContext(ctx, `INSERT INTO project_file_entries(project_id,parent,name,kind,version) VALUES($1,$2,$3,'file',$4) ON CONFLICT DO NOTHING`, project, parent, f.Name, f.Version)
	} else {
		result, err = tx.ExecContext(ctx, `UPDATE project_file_entries SET version=$4 WHERE project_id=$1 AND parent=$2 AND name=$3 AND kind='file' AND version=$5`, project, parent, f.Name, f.Version, base)
	}
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrProjectFileConflict
	}
	return tx.Commit()
}

// Remove the current file entry. Immutable versions can still be read by version ID.
func (s *Store) DeleteProjectFile(ctx context.Context, project, path, version string) error {
	parent, name := splitProjectFile(path)
	var removed string
	err := s.DB.QueryRowContext(ctx, `DELETE FROM project_file_entries WHERE project_id=$1 AND parent=$2 AND name=$3 AND kind='file' AND version=$4 RETURNING version`, project, parent, name, version).Scan(&removed)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrProjectFileConflict
	}
	return err
}

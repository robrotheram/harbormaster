package store

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
)

func TestStartupMigrationsAreVersionedAndRepeatable(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "migration.db")
	for i := 0; i < 2; i++ {
		s, err := Open(context.Background(), path)
		if err != nil {
			t.Fatal(err)
		}
		var count, version int
		if err = s.DB.QueryRow(`SELECT count(*), max(version) FROM schema_migrations`).Scan(&count, &version); err != nil {
			t.Fatal(err)
		}
		if count != len(s.migrationSteps()) || version != count {
			t.Fatalf("migration versions: count %d, latest %d", count, version)
		}
		for _, table := range []string{"dataset_connections", "data_connections", "saved_visualizations", "visualization_titles", "history_cache", "history_cache_state", "project_members", "agent_subscriptions", "worker_agent_subscriptions", "work_review_history", "forge_accounts", "work_items", "work_attempts", "schedules", "orchestration_runs", "workspaces"} {
			if _, err = s.DB.Exec(`SELECT 1 FROM ` + table + ` LIMIT 1`); err != nil {
				t.Fatalf("schema unavailable before requests: %s: %v", table, err)
			}
		}
		if err = s.DB.Close(); err != nil {
			t.Fatal(err)
		}
	}
}

func TestPreReleaseMetadataRequiresFreshDatabase(t *testing.T) {
	t.Parallel()
	for name, statements := range map[string][]string{
		"old version one": {
			`CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY)`,
			`INSERT INTO schema_migrations VALUES(1)`,
		},
		"unversioned": {
			`CREATE TABLE workspaces(id TEXT PRIMARY KEY)`,
		},
	} {
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			path := filepath.Join(t.TempDir(), "legacy.db")
			db, err := sql.Open("sqlite", path)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			for _, q := range statements {
				if _, err := db.Exec(q); err != nil {
					t.Fatal(err)
				}
			}
			if s, err := Open(ctx, path); err == nil {
				s.DB.Close()
				t.Fatal("opened pre-release metadata")
			} else if !errors.Is(err, ErrPreReleaseSchema) {
				t.Fatal(err)
			}
			var count int
			if err := db.QueryRow(`SELECT count(*) FROM sqlite_schema WHERE type='table'`).Scan(&count); err != nil || count != 1 {
				t.Fatal("startup changed the pre-release schema", count, err)
			}
		})
	}
}

func TestProjectFileIDMigration(t *testing.T) {
	ctx := t.Context()
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	_, err = tx.ExecContext(ctx, `CREATE TABLE project_file_versions(project_id TEXT, version TEXT,base_version TEXT);
 INSERT INTO project_file_versions VALUES('p','v1',''),('p','v3','v2'),('p','v2','v1'),('p','v4',''),('other','v2','')`)
	if err != nil {
		t.Fatal(err)
	}
	if err = migrateProjectFileIDs(ctx, tx); err != nil {
		t.Fatal(err)
	}
	var count int
	err = tx.QueryRowContext(ctx, `SELECT count(*) FROM project_file_versions WHERE file_id=CASE WHEN project_id='other' THEN 'file_v2' WHEN version='v4' THEN 'file_v4' ELSE 'file_v1' END`).Scan(&count)
	if err != nil || count != 5 {
		t.Fatal(count, err)
	}
}

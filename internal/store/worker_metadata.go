package store

import (
	"context"
	"database/sql"
	"fmt"
	"github.com/jackc/pgx/v5/stdlib"
	"log/slog"
)

const WorkerMetadataResponseLimit = 2 << 20
const WorkerMetadataRecordLimit = 96 << 10

type MetadataQuota struct{ Rows, Bytes int64 }
type WorkerMetadataLimits struct {
	History, Tasks MetadataQuota
	ReportOnly     bool
}

func DefaultWorkerMetadataLimits() WorkerMetadataLimits {
	return WorkerMetadataLimits{History: MetadataQuota{Rows: 20000, Bytes: 64 << 20}, Tasks: MetadataQuota{Rows: 10000, Bytes: 16 << 20}}
}

type metadataUsage struct{ rows, bytes, attempted, admitted, rejected, blocked int64 }

func (u metadataUsage) fits(q MetadataQuota, rows, bytes int64) bool {
	return (rows <= 0 || u.rows+rows <= q.Rows) && (bytes <= 0 || u.bytes+bytes <= q.Bytes)
}

func lockMetadataUsage(ctx context.Context, tx *sql.Tx, workspace, dataset string) (metadataUsage, error) {
	var u metadataUsage
	_, err := tx.ExecContext(ctx, `INSERT INTO worker_metadata_usage(workspace_id,dataset) VALUES($1,$2) ON CONFLICT(workspace_id,dataset) DO UPDATE SET dataset=excluded.dataset`, workspace, dataset)
	if err == nil {
		err = tx.QueryRowContext(ctx, `SELECT row_count,byte_count FROM worker_metadata_usage WHERE workspace_id=$1 AND dataset=$2`, workspace, dataset).Scan(&u.rows, &u.bytes)
	}
	return u, err
}
func (u metadataUsage) save(ctx context.Context, tx *sql.Tx, workspace, dataset string) error {
	_, err := tx.ExecContext(ctx, `UPDATE worker_metadata_usage SET row_count=$3,byte_count=$4,attempted_bytes=attempted_bytes+$5,admitted_bytes=admitted_bytes+$6,rejected_records=rejected_records+$7,blocked_bytes=$8 WHERE workspace_id=$1 AND dataset=$2`, workspace, dataset, u.rows, u.bytes, u.attempted, u.admitted, u.rejected, u.blocked)
	return err
}

func (s *Store) migrateWorkerMetadata(ctx context.Context, tx *sql.Tx) error {
	for _, q := range []string{
		`CREATE TABLE worker_metadata_usage(workspace_id TEXT NOT NULL,dataset TEXT NOT NULL,row_count BIGINT NOT NULL DEFAULT 0,byte_count BIGINT NOT NULL DEFAULT 0,attempted_bytes BIGINT NOT NULL DEFAULT 0,admitted_bytes BIGINT NOT NULL DEFAULT 0,rejected_records BIGINT NOT NULL DEFAULT 0,blocked_bytes BIGINT NOT NULL DEFAULT 0,PRIMARY KEY(workspace_id,dataset))`,
		`ALTER TABLE task_metadata ADD COLUMN authoritative BOOLEAN NOT NULL DEFAULT FALSE`,
	} {
		if _, err := tx.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	_, pg := s.DB.Driver().(*stdlib.Driver)
	for _, ds := range []struct{ name, table, id, body string }{{"history", "history_cache", "audit_seq", "body"}, {"tasks", "task_metadata", "id", "metadata"}} {
		size := "length(CAST(" + ds.body + " AS BLOB))"
		if pg {
			size = "octet_length(" + ds.body + ")"
		}
		var after any = ""
		if ds.name == "history" {
			after = int64(0)
		}
		for {
			rows, err := tx.QueryContext(ctx, "SELECT "+ds.id+",workspace_id,"+size+" FROM "+ds.table+" WHERE "+ds.id+">$1 ORDER BY "+ds.id+" LIMIT 512", after)
			if err != nil {
				return err
			}
			counts := map[string]metadataUsage{}
			for rows.Next() {
				var owner string
				var n int64
				if err = rows.Scan(&after, &owner, &n); err != nil {
					rows.Close()
					return err
				}
				u := counts[owner]
				u.rows++
				u.bytes += n
				counts[owner] = u
			}
			if err = rows.Err(); err != nil {
				rows.Close()
				return err
			}
			rows.Close()
			if len(counts) == 0 {
				break
			}
			for owner, u := range counts {
				_, err = tx.ExecContext(ctx, `INSERT INTO worker_metadata_usage(workspace_id,dataset,row_count,byte_count) VALUES($1,$2,$3,$4) ON CONFLICT(workspace_id,dataset) DO UPDATE SET row_count=worker_metadata_usage.row_count+excluded.row_count,byte_count=worker_metadata_usage.byte_count+excluded.byte_count`, owner, ds.name, u.rows, u.bytes)
				if err != nil {
					return err
				}
			}
		}
		// Administrative pruning returns capacity to the workspace immediately.
		bytes := "length(CAST(OLD." + ds.body + " AS BLOB))"
		cond := ""
		if ds.name == "tasks" {
			cond = " AND NOT OLD.authoritative"
		}
		name := "release_" + ds.name + "_quota"
		release := func(n string) string {
			return fmt.Sprintf("UPDATE worker_metadata_usage SET row_count=row_count-1,byte_count=byte_count-%s WHERE workspace_id=OLD.workspace_id AND dataset='%s'%s", n, ds.name, cond)
		}
		trigger := "CREATE TRIGGER " + name + " AFTER DELETE ON " + ds.table + " BEGIN " + release(bytes) + "; END"
		if pg {
			_, err := tx.ExecContext(ctx, "CREATE FUNCTION "+name+"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN "+release("octet_length(OLD."+ds.body+")")+"; RETURN OLD; END $$")
			if err != nil {
				return err
			}
			trigger = "CREATE TRIGGER " + name + " AFTER DELETE ON " + ds.table + " FOR EACH ROW EXECUTE FUNCTION " + name + "()"
		}
		if _, err := tx.ExecContext(ctx, trigger); err != nil {
			return err
		}
		quota := s.MetadataLimits.History
		if ds.name == "tasks" {
			quota = s.MetadataLimits.Tasks
		}
		var over int64
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM worker_metadata_usage WHERE dataset=$1 AND (row_count>$2 OR byte_count>$3)`, ds.name, quota.Rows, quota.Bytes).Scan(&over); err != nil {
			return err
		}
		if over > 0 {
			slog.Warn("existing worker metadata exceeds quota", "dataset", ds.name, "workspaces", over)
		}
	}
	return nil
}

package store

import (
	"context"
	"database/sql"
)

func migrateMatrixConfig(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, `CREATE TABLE matrix_config(
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),revision BIGINT NOT NULL,
 homeserver TEXT NOT NULL,bot TEXT NOT NULL,credential TEXT NOT NULL)`); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO matrix_config VALUES (1,0,'','','')`)
	return err
}

type MatrixConfig struct {
	Revision                    int64
	Homeserver, Bot, Credential string
}

func (s *Store) MatrixSettings(ctx context.Context) (MatrixConfig, error) {
	var c MatrixConfig
	err := s.DB.QueryRowContext(ctx, `SELECT revision,homeserver,bot,credential FROM matrix_config WHERE singleton=1`).Scan(&c.Revision, &c.Homeserver, &c.Bot, &c.Credential)
	return c, err
}

// Token rotation keeps personal links. Changing the destination or removing
// the bot invalidates every link and outstanding pairing challenge.
func (s *Store) SaveMatrixSettings(ctx context.Context, old, next MatrixConfig) (bool, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	ok, err := changedMatrixLink(tx.ExecContext(ctx, `UPDATE matrix_config SET revision=revision+1,homeserver=$1,bot=$2,credential=$3 WHERE singleton=1 AND revision=$4`, next.Homeserver, next.Bot, next.Credential, old.Revision))
	if !ok || err != nil {
		return false, err
	}
	if old.Bot != next.Bot || old.Homeserver != next.Homeserver {
		if _, err := tx.ExecContext(ctx, "DELETE FROM matrix_links"); err != nil {
			return false, err
		}
	}
	return true, tx.Commit()
}

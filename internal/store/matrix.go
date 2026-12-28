package store

import (
	"context"
	"database/sql"
	"errors"
)

func migrateMatrixLinks(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `CREATE TABLE matrix_links (
 owner TEXT PRIMARY KEY, human TEXT NOT NULL, email TEXT NOT NULL,
 bot TEXT NOT NULL, sender TEXT NOT NULL, room TEXT,
 challenge TEXT UNIQUE, expires BIGINT NOT NULL, binding TEXT NOT NULL UNIQUE,
 UNIQUE(bot, room))`)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `CREATE UNIQUE INDEX matrix_linked_sender ON matrix_links(bot,sender) WHERE room IS NOT NULL`)
	return err
}

type MatrixLink struct {
	Owner, Human, Email, Bot, Sender, Binding string
}

// A new challenge can replace a pending one. A linked account must be
// disconnected explicitly before another account can take its place.
func (s *Store) StartMatrixLink(ctx context.Context, link MatrixLink, digest string, expires int64) (bool, error) {
	return changedMatrixLink(s.DB.ExecContext(ctx, `INSERT INTO matrix_links(owner,human,email,bot,sender,challenge,expires,binding)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(owner) DO UPDATE SET
 human=excluded.human,email=excluded.email,bot=excluded.bot,sender=excluded.sender,
 challenge=excluded.challenge,expires=excluded.expires,binding=excluded.binding
 WHERE matrix_links.room IS NULL OR matrix_links.bot<>excluded.bot`,
		link.Owner, link.Human, link.Email, link.Bot, link.Sender, digest, expires, link.Binding))
}

func changedMatrixLink(res sql.Result, err error) (bool, error) {
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

func (s *Store) MatrixAccount(ctx context.Context, owner, bot string) (string, error) {
	var sender string
	err := s.DB.QueryRowContext(ctx, `SELECT sender FROM matrix_links WHERE owner=$1 AND bot=$2 AND room IS NOT NULL`, owner, bot).Scan(&sender)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return sender, err
}

func (s *Store) MatrixPending(ctx context.Context, bot, sender string, now int64) (bool, error) {
	var pending bool
	err := s.DB.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM matrix_links WHERE bot=$1 AND sender=$2 AND expires>$3 AND room IS NULL)`, bot, sender, now).Scan(&pending)
	return pending, err
}

func (s *Store) ConfirmMatrixLink(ctx context.Context, bot, sender, room, digest string, now int64) (bool, error) {
	return changedMatrixLink(s.DB.ExecContext(ctx, `UPDATE matrix_links SET room=$3, challenge=NULL, expires=0
 WHERE bot=$1 AND sender=$2 AND challenge=$4 AND expires>$5 AND room IS NULL
 AND NOT EXISTS(SELECT 1 FROM matrix_links WHERE bot=$1 AND (sender=$2 OR room=$3) AND room IS NOT NULL)`, bot, sender, room, digest, now))
}

func (s *Store) MatrixActor(ctx context.Context, bot, sender, room string) (MatrixLink, error) {
	var link MatrixLink
	err := s.DB.QueryRowContext(ctx, `SELECT owner,human,email,binding FROM matrix_links WHERE bot=$1 AND sender=$2 AND room=$3`, bot, sender, room).Scan(&link.Owner, &link.Human, &link.Email, &link.Binding)
	return link, err
}

func (s *Store) UnlinkMatrix(ctx context.Context, owner, bot, binding string) error {
	_, err := s.DB.ExecContext(ctx, `DELETE FROM matrix_links WHERE owner=$1 AND bot=$2 AND ($3='' OR binding=$3)`, owner, bot, binding)
	return err
}

func (s *Store) CancelMatrixLink(ctx context.Context, owner, bot string) error {
	_, err := s.DB.ExecContext(ctx, `DELETE FROM matrix_links WHERE owner=$1 AND bot=$2 AND room IS NULL`, owner, bot)
	return err
}

// ApproveMatrixChat binds the exact encrypted conversation that received
// the approval URL. Never replace an active account or a newer bot setup.
func (s *Store) ApproveMatrixChat(ctx context.Context, link MatrixLink, room string, revision int64) (bool, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	ok, err := changedMatrixLink(tx.ExecContext(ctx, `UPDATE matrix_config SET revision=revision WHERE singleton=1 AND bot=$1 AND revision=$2`, link.Bot, revision))
	if err != nil || !ok {
		return false, err
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM matrix_links WHERE owner=$1 AND room IS NULL`, link.Owner); err != nil {
		return false, err
	}
	ok, err = changedMatrixLink(tx.ExecContext(ctx, `INSERT INTO matrix_links(owner,human,email,bot,sender,room,expires,binding)
 VALUES($1,$2,$3,$4,$5,$6,0,$7) ON CONFLICT DO NOTHING`,
		link.Owner, link.Human, link.Email, link.Bot, link.Sender, room, link.Binding))
	if err != nil || !ok {
		return false, err
	}
	return true, tx.Commit()
}

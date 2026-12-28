// Package store owns the assistant's PostgreSQL schema.
package store

import (
	"context"

	"agent-workbench/assistant/internal/today"
	"agent-workbench/assistant/protocol"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Store struct{ pool *pgxpool.Pool }

func Open(ctx context.Context, dsn string) (*Store, error) {
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		return nil, err
	}
	_, err = pool.Exec(ctx, `CREATE TABLE IF NOT EXISTS today_orders (
 owner_id text PRIMARY KEY, revision bigint NOT NULL DEFAULT 0, action_ids text[] NOT NULL DEFAULT '{}'
 )`)
	if err != nil {
		pool.Close()
		return nil, err
	}
	return &Store{pool}, nil
}
func (s *Store) Close() { s.pool.Close() }

// A row lock serialises the initial insert, automatic reconciliation and
// explicit moves for this owner, without locking other users' lists.
func (s *Store) Apply(ctx context.Context, req protocol.Request) (protocol.Order, error) {
	var old protocol.Order
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return old, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `INSERT INTO today_orders(owner_id) VALUES($1) ON CONFLICT DO NOTHING`, req.Owner); err != nil {
		return old, err
	}
	err = tx.QueryRow(ctx, `SELECT revision,action_ids FROM today_orders WHERE owner_id=$1 FOR UPDATE`, req.Owner).Scan(&old.Revision, &old.IDs)
	if err != nil {
		return old, err
	}
	next, err := today.Reconcile(old, req)
	if err != nil {
		return old, err
	}
	if next.Revision != old.Revision {
		if _, err = tx.Exec(ctx, `UPDATE today_orders SET revision=$2, action_ids=$3 WHERE owner_id=$1`, req.Owner, next.Revision, next.IDs); err != nil {
			return old, err
		}
	}
	return next, tx.Commit(ctx)
}

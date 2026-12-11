// Package leadership fences scheduler and reconciler writes by lease generation.
package leadership

import (
	"context"
	"database/sql"
	"errors"
)

var ErrSuperseded = errors.New("control-plane leadership superseded")

type generationKey struct{}
type generation struct {
	holder string
	number int
}

func Activate(ctx context.Context, db *sql.DB, holder string, number int) (context.Context, error) {
	result, err := db.ExecContext(ctx, "UPDATE controlplane_leadership SET generation=$1,holder=$2 WHERE id=1 AND (generation<$1 OR (generation=$1 AND holder=$2))", number, holder)
	if err != nil {
		return nil, err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return nil, ErrSuperseded
	}
	return context.WithValue(ctx, generationKey{}, generation{holder, number}), nil
}

// Begin takes a write lock on the generation until the mutation commits. A
// replacement cannot advance the fence while a checked write remains in flight.
func Begin(ctx context.Context, db *sql.DB) (*sql.Tx, error) {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	g, ok := ctx.Value(generationKey{}).(generation)
	if !ok {
		return tx, nil
	}
	res, err := tx.ExecContext(ctx, "UPDATE controlplane_leadership SET generation=generation WHERE id=1 AND generation=$1 AND holder=$2", g.number, g.holder)
	if err != nil {
		tx.Rollback()
		return nil, err
	}
	n, err := res.RowsAffected()
	if err != nil || n != 1 {
		tx.Rollback()
		return nil, ErrSuperseded
	}
	return tx, nil
}

func Exec(ctx context.Context, db *sql.DB, query string, args ...any) (sql.Result, error) {
	if _, ok := ctx.Value(generationKey{}).(generation); !ok {
		return db.ExecContext(ctx, query, args...)
	}
	tx, err := Begin(ctx, db)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	result, err := tx.ExecContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	return result, tx.Commit()
}

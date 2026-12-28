//go:build integration

package store

import (
	"errors"
	"net/url"
	"os"
	"slices"
	"testing"

	"agent-workbench/assistant/protocol"
	"github.com/jackc/pgx/v5"
)

func TestConcurrentOrderAndRestart(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL is unset")
	}
	ctx := t.Context()
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	var schema string
	if err := conn.QueryRow(ctx, "SELECT 'today_' || pg_backend_pid()").Scan(&schema); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	defer conn.Exec(ctx, "DROP SCHEMA "+schema+" CASCADE")
	cfg, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	q := cfg.Query()
	q.Set("search_path", schema)
	cfg.RawQuery = q.Encode()
	dsn = cfg.String()
	db, err := Open(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	req := protocol.Request{Owner: "first", Eligible: []string{"a", "b", "c"}}
	if _, err := db.Apply(ctx, req); err != nil {
		t.Fatal(err)
	}
	results := make(chan error, 2)
	for _, id := range []string{"a", "b"} {
		go func(in protocol.Request) {
			in.Move = &protocol.Move{ID: id, Revision: 1}
			_, err := db.Apply(ctx, in)
			results <- err
		}(req)
	}
	first, second := <-results, <-results
	if first != nil {
		first, second = second, first
	}
	if first != nil || !errors.Is(second, protocol.ErrConflict) {
		t.Fatal(first, second)
	}
	db.Close()
	reopened, err := Open(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	result, err := reopened.Apply(ctx, req)
	if err != nil || result.Revision != 2 || slices.Equal(result.IDs, req.Eligible) {
		t.Fatal(result, err)
	}
	req.Owner = "second"
	other, err := reopened.Apply(ctx, req)
	if err != nil || !slices.Equal(other.IDs, req.Eligible) {
		t.Fatal(other, err)
	}
}

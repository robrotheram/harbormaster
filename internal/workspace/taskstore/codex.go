package taskstore

import "context"

// Only the latest successful task may advance a mutable CLI thread. Keep
// native identifiers in the private worker database, never in task receipts.
const CodexSessionsSchema = `CREATE TABLE codex_sessions(
	task_id TEXT PRIMARY KEY, thread_id TEXT UNIQUE NOT NULL,
	worktree TEXT NOT NULL, model TEXT NOT NULL, work_kind TEXT NOT NULL)`

func (r *Repository) HasCodexSession(ctx context.Context, task string) bool {
	var exists bool
	return r.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM codex_sessions WHERE task_id=?)`, task).Scan(&exists) == nil && exists
}

// Claim before launch. A crash, cancellation or ambiguous failure must never
// allow a different child to inherit a partially executed turn.
func (r *Repository) TakeCodexSession(ctx context.Context, task, tree, model, kind string) string {
	var thread string
	err := r.db.QueryRowContext(ctx, `DELETE FROM codex_sessions
		WHERE task_id=? AND worktree=? AND model=? AND work_kind=?
		AND EXISTS(SELECT 1 FROM tasks WHERE id=? AND state='succeeded')
		RETURNING thread_id`, task, tree, model, kind, task).Scan(&thread)
	if err != nil {
		return ""
	}
	return thread
}

func (r *Repository) SaveCodexSession(ctx context.Context, task, thread, tree, model, kind string) error {
	_, err := r.db.ExecContext(ctx, `INSERT INTO codex_sessions(task_id,thread_id,worktree,model,work_kind) VALUES(?,?,?,?,?)`, task, thread, tree, model, kind)
	return err
}

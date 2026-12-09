package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"unicode"

	"agent-workbench/internal/shared"
)

type DesignThread struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Parent   string `json:"parent_id,omitempty"`
	Fork     int    `json:"fork_revision,omitempty"`
	Archived bool   `json:"archived,omitempty"`
}

func migrateDesignThreads(ctx context.Context, tx *sql.Tx) error {
	for _, q := range []string{
		`CREATE TABLE design_threads(project_id TEXT NOT NULL REFERENCES design_rooms(project_id) ON DELETE CASCADE, id TEXT NOT NULL, title TEXT NOT NULL, parent_id TEXT NOT NULL, fork_revision INTEGER NOT NULL, created_revision INTEGER NOT NULL, PRIMARY KEY(project_id,id))`,
		"ALTER TABLE design_turns ADD COLUMN thread_id TEXT NOT NULL DEFAULT ''",
		"ALTER TABLE design_turns ADD COLUMN brief TEXT NOT NULL DEFAULT ''",
		// Older rooms kept only the current brief. It is safe to attach that
		// summary at the latest exchange, never at an earlier fork point.
		`UPDATE design_turns SET brief=COALESCE((SELECT r.brief FROM design_rooms r WHERE r.project_id=design_turns.project_id),'')
          WHERE revision=(SELECT MAX(d.revision) FROM design_turns d WHERE d.project_id=design_turns.project_id)`,
		"ALTER TABLE design_ticket_comments ADD COLUMN thread_id TEXT NOT NULL DEFAULT ''",
		"ALTER TABLE design_tickets ADD COLUMN thread_id TEXT NOT NULL DEFAULT ''",
		"ALTER TABLE design_tickets ADD COLUMN created_revision INTEGER NOT NULL DEFAULT 0",
		"CREATE INDEX design_turn_thread ON design_turns(project_id,thread_id,revision)",
		"CREATE INDEX design_comment_thread ON design_ticket_comments(project_id,thread_id,revision)",
	} {
		if _, err := tx.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	// Restore known cutoffs for proposals created before threads existed.
	rows, err := tx.QueryContext(ctx, `SELECT project_id,revision,exchange FROM design_turns WHERE exchange LIKE '%"suggested_tasks"%' ORDER BY project_id,revision`)
	if err != nil {
		return err
	}
	type receipt struct {
		project  string
		revision int
		tasks    []string
	}
	var receipts []receipt
	for rows.Next() {
		var r receipt
		var raw string
		var turn shared.DesignExchange
		if err = rows.Scan(&r.project, &r.revision, &raw); err != nil {
			rows.Close()
			return err
		}
		if err = json.Unmarshal([]byte(raw), &turn); err != nil {
			rows.Close()
			return err
		}
		r.tasks = turn.SuggestedTasks
		receipts = append(receipts, r)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return err
	}
	if err = rows.Close(); err != nil {
		return err
	}
	for _, r := range receipts {
		for _, id := range r.tasks {
			if _, err = tx.ExecContext(ctx, "UPDATE design_tickets SET created_revision=$1 WHERE project_id=$2 AND id=$3", r.revision, r.project, id); err != nil {
				return err
			}
		}
	}
	_, err = tx.ExecContext(ctx, `UPDATE design_tickets SET created_revision=COALESCE((SELECT MIN(c.revision) FROM design_ticket_comments c WHERE c.project_id=design_tickets.project_id AND c.ticket_id=design_tickets.id),0) WHERE created_revision=0`)
	return err
}

// A fork reads its ancestors only through their inclusive fork points. The
// exclusive ceiling also serves the discussion page cursor. The empty ID is
// the project's original conversation, including rows written before threads.
const designLineage = `WITH RECURSIVE lineage(project_id,id,ceiling) AS (
    SELECT CAST($1 AS TEXT), CAST($2 AS TEXT), CAST($3 AS BIGINT)
    WHERE CAST($2 AS TEXT)='' OR EXISTS(SELECT 1 FROM design_threads WHERE project_id=$1 AND id=$2 AND state<>'deleted')
    UNION ALL
    SELECT l.project_id,t.parent_id,CASE WHEN l.ceiling <= t.fork_revision THEN l.ceiling ELSE t.fork_revision+1 END
    FROM lineage l JOIN design_threads t ON t.project_id=l.project_id AND t.id=l.id WHERE t.fork_revision>0
) `

func migrateDesignThreadTitles(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, "ALTER TABLE design_threads ADD COLUMN display_title TEXT")
	return err
}

// Keep the original create payload for retries after a rename.
const designThreadTitle = `COALESCE(display_title,NULLIF(title,''),'New thread')`

func designQuestionTitle(question string) string {
	words := strings.FieldsFunc(question, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) })
	var title strings.Builder
	for _, r := range strings.Join(words, " ") {
		if title.Len()+len(string(r)) > 76 {
			return strings.TrimSpace(title.String()) + "…"
		}
		title.WriteRune(r)
	}
	return title.String()
}

func (s *Store) RenameDesignThread(ctx context.Context, project, id, previous, title string) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Use the room's normal write order and publish the rename as one revision.
	if _, err = tx.ExecContext(ctx, "UPDATE design_rooms SET revision=revision+1 WHERE project_id=$1", project); err != nil {
		return err
	}
	var current string
	if err = tx.QueryRowContext(ctx, "SELECT "+designThreadTitle+" FROM design_threads WHERE project_id=$1 AND id=$2 AND state<>'deleted'", project, id).Scan(&current); err != nil {
		return err
	}
	if current == title {
		return nil
	}
	if current != previous {
		return sql.ErrNoRows
	}
	if _, err = tx.ExecContext(ctx, "UPDATE design_threads SET display_title=$1 WHERE project_id=$2 AND id=$3", title, project, id); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) DesignThreads(ctx context.Context, project string) ([]DesignThread, error) {
	rows, err := s.DB.QueryContext(ctx, "SELECT id,"+designThreadTitle+",parent_id,fork_revision,state='archived' FROM design_threads WHERE project_id=$1 AND state<>'deleted' ORDER BY created_revision", project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var threads []DesignThread
	for rows.Next() {
		var t DesignThread
		if err = rows.Scan(&t.ID, &t.Title, &t.Parent, &t.Fork, &t.Archived); err != nil {
			return nil, err
		}
		threads = append(threads, t)
	}
	return threads, rows.Err()
}

func (s *Store) CreateDesignThread(ctx context.Context, project string, t DesignThread) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var next int
	if err = tx.QueryRowContext(ctx, `INSERT INTO design_rooms(project_id,revision,scene) VALUES($1,1,'[]') ON CONFLICT(project_id) DO UPDATE SET revision=design_rooms.revision+1 RETURNING revision`, project).Scan(&next); err != nil {
		return err
	}
	existing := DesignThread{ID: t.ID}
	var state string
	// A fork can predate its current parent only when main was archived
	// or deleted. Its original create request used the empty parent ID.
	err = tx.QueryRowContext(ctx, `SELECT t.title,CASE WHEN p.created_revision>t.created_revision THEN '' ELSE t.parent_id END,t.fork_revision,t.state
		FROM design_threads t LEFT JOIN design_threads p ON p.project_id=t.project_id AND p.id=t.parent_id
		WHERE t.project_id=$1 AND t.id=$2`, project, t.ID).Scan(&existing.Title, &existing.Parent, &existing.Fork, &state)
	if err == nil {
		if existing == t && state != "deleted" {
			return nil
		}
		return sql.ErrNoRows
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if t.Fork > 0 {
		if t.Fork >= next {
			return sql.ErrNoRows
		}
		var found int
		err = tx.QueryRowContext(ctx, designLineage+`SELECT 1 FROM lineage l JOIN design_turns d ON d.project_id=l.project_id AND d.thread_id=l.id AND d.revision<l.ceiling WHERE d.revision=$4
          UNION ALL SELECT 1 FROM lineage l JOIN design_ticket_comments c ON c.project_id=l.project_id AND c.thread_id=l.id AND c.revision<l.ceiling WHERE c.revision=$4 LIMIT 1`, project, t.Parent, next, t.Fork).Scan(&found)
		if err != nil {
			return err
		}
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO design_threads(project_id,id,title,parent_id,fork_revision,created_revision) VALUES($1,$2,$3,$4,$5,$6)", project, t.ID, t.Title, t.Parent, t.Fork, next)
	if err != nil {
		return err
	}
	return tx.Commit()
}

func migrateDesignThreadState(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, "ALTER TABLE design_threads ADD COLUMN state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','archived','deleted'))"); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, "ALTER TABLE design_rooms ADD COLUMN main_generation INTEGER NOT NULL DEFAULT 0")
	return err
}

// The empty ID always opens the current main conversation. Move its history
// to a stable ID before resetting it so existing forks keep their cutoffs.
func detachMainThread(ctx context.Context, tx *sql.Tx, project string, revision int) (string, error) {
	id := shared.NewID("thread_")
	title := "Main conversation"
	var raw string
	err := tx.QueryRowContext(ctx, "SELECT exchange FROM design_turns WHERE project_id=$1 AND thread_id='' ORDER BY revision LIMIT 1", project).Scan(&raw)
	if err == nil {
		var turn shared.DesignExchange
		if err := json.Unmarshal([]byte(raw), &turn); err != nil {
			return "", err
		}
		if first := designQuestionTitle(turn.Question); first != "" {
			title = first
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return "", err
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO design_threads(project_id,id,title,parent_id,fork_revision,created_revision) VALUES($1,$2,$3,'',0,$4)", project, id, title, revision); err != nil {
		return "", err
	}
	for _, q := range []string{
		"UPDATE design_turns SET thread_id=$2 WHERE project_id=$1 AND thread_id=''",
		"UPDATE design_ticket_comments SET thread_id=$2 WHERE project_id=$1 AND thread_id=''",
		"UPDATE design_tickets SET thread_id=$2 WHERE project_id=$1 AND thread_id=''",
		"UPDATE design_threads SET parent_id=$2 WHERE project_id=$1 AND parent_id='' AND fork_revision>0",
	} {
		if _, err = tx.ExecContext(ctx, q, project, id); err != nil {
			return "", err
		}
	}
	_, err = tx.ExecContext(ctx, "UPDATE design_rooms SET main_generation=$2,brief='' WHERE project_id=$1", project, revision)
	return id, err
}

func (s *Store) ChangeDesignThreadState(ctx context.Context, project, id, state string, base int) error {
	return s.changeDesignView(ctx, project, base, func(tx *sql.Tx, revision int) error {
		var err error
		if id == "" {
			if state == "active" {
				return sql.ErrNoRows
			}
			id, err = detachMainThread(ctx, tx, project, revision)
			if err != nil {
				return err
			}
		}
		var found string
		if err = tx.QueryRowContext(ctx, "UPDATE design_threads SET state=$3 WHERE project_id=$1 AND id=$2 AND state<>'deleted' RETURNING id", project, id, state).Scan(&found); err != nil {
			return err
		}
		if state == "deleted" {
			// Forks reference their inherited exchanges by revision.
			_, err = tx.ExecContext(ctx, `DELETE FROM design_turns WHERE project_id=$1 AND thread_id=$2 AND revision>(
                SELECT COALESCE(MAX(fork_revision),0) FROM design_threads WHERE project_id=$1 AND parent_id=$2)`, project, id)
		}
		return err
	})
}

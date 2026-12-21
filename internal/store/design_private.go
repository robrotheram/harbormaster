package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"agent-workbench/internal/shared"
)

// Existing threads were shared and have no reliable owner. Preserve them
// for explicit administrator audits. Move the old main's messages and forks
// together so they cannot inherit future operator exchanges.
func migratePrivateDesignThreads(ctx context.Context, tx *sql.Tx) error {
	for _, q := range []string{
		"ALTER TABLE design_threads ADD COLUMN owner_id TEXT NOT NULL DEFAULT ''",
		"CREATE INDEX design_thread_owner ON design_threads(project_id,owner_id,created_revision)",
		"DELETE FROM conversation_pins WHERE thread_key LIKE 'design:%'",
	} {
		if _, err := tx.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	rows, err := tx.QueryContext(ctx, `SELECT project_id,revision FROM design_rooms r
		WHERE brief<>'' OR EXISTS(SELECT 1 FROM design_turns WHERE project_id=r.project_id AND thread_id='')
		OR EXISTS(SELECT 1 FROM design_tickets WHERE project_id=r.project_id AND thread_id='')
		OR EXISTS(SELECT 1 FROM design_ticket_comments WHERE project_id=r.project_id AND thread_id='')
		OR EXISTS(SELECT 1 FROM design_threads WHERE project_id=r.project_id AND parent_id='' AND fork_revision>0)`)
	if err != nil {
		return err
	}
	defer rows.Close()
	old := map[string]int{}
	for rows.Next() {
		var project string
		var revision int
		if err := rows.Scan(&project, &revision); err != nil {
			return err
		}
		old[project] = revision
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for project, rev := range old {
		if _, err := detachMainThread(ctx, tx, project, "", "", rev); err != nil {
			return err
		}
	}
	return nil
}

const personalMainPrefix = "personal_main_"

func personalMain(id string) bool { return strings.HasPrefix(id, personalMainPrefix) }

// The original empty storage ID now belongs exclusively to the local operator.
// Human identities get a stable private ID while the client still sees "".
func mainDesignID(actor string) string {
	if actor == "operator" {
		return ""
	}
	return fmt.Sprintf("%s%x", personalMainPrefix, sha256.Sum256([]byte(actor)))
}

type threadReader interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func (s *Store) ResolveDesignThread(ctx context.Context, project, actor, id string, audit bool) (string, error) {
	return resolveDesignThread(ctx, s.DB, project, actor, id, audit)
}

func resolveDesignThread(ctx context.Context, db threadReader, project, actor, id string, audit bool) (string, error) {
	if actor == "" || (id != "" && !shared.ValidID(id)) || (!audit && personalMain(id)) {
		return "", ErrNotFound
	}
	main := id == "" && !audit
	if main {
		id = mainDesignID(actor)
	}
	if id == "" {
		return "", nil
	}
	var owner, state string
	err := db.QueryRowContext(ctx, `SELECT owner_id,state FROM design_threads WHERE project_id=$1 AND id=$2`, project, id).Scan(&owner, &state)
	if main && errors.Is(err, sql.ErrNoRows) {
		return id, nil
	}
	if err != nil {
		return "", err
	}
	if state == "deleted" || (!audit && owner != actor) {
		return "", ErrNotFound
	}
	return id, nil
}

// A room read must not allocate a thread. Create the main row only on the
// first write, under the same project revision lock as the new exchange.
func ensureMainThread(ctx context.Context, tx *sql.Tx, project, actor, thread string) error {
	if !personalMain(thread) {
		return nil
	}
	if actor == "" || thread != mainDesignID(actor) {
		return ErrNotFound
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO design_threads(project_id,id,title,parent_id,fork_revision,created_revision,owner_id)
		VALUES($1,$2,'Main conversation','',0,0,$3) ON CONFLICT(project_id,id) DO NOTHING`, project, thread, actor)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n != 0 {
		return err
	}
	// A legacy ID may predate the reserved prefix. Never append personal
	// content to an unowned or deleted thread with that ID.
	_, err = resolveDesignThread(ctx, tx, project, actor, "", false)
	return err
}

type DesignThreadItem struct {
	DesignThread
	Owner string `json:"owner_id"`
}

type DesignThreadIndex struct {
	Items          []DesignThreadItem `json:"items"`
	MainGeneration int                `json:"main_generation,omitempty"`
	mainHasContent bool
}

func (s *Store) DesignThreadIndex(ctx context.Context, project, actor string, audit bool) (DesignThreadIndex, error) {
	if actor == "" {
		return DesignThreadIndex{}, ErrNotFound
	}
	main := mainDesignID(actor)
	if audit {
		main = ""
	}
	var index DesignThreadIndex
	rows, err := s.DB.QueryContext(ctx, `WITH threads(id,title,parent_id,fork_revision,archived,created_revision,owner_id,feature_id) AS (
		SELECT '', 'Main conversation', '', 0, FALSE, -1, 'operator', ''
		UNION ALL SELECT id,`+designThreadTitle+`,parent_id,fork_revision,state='archived',created_revision,owner_id,feature_id
			FROM design_threads WHERE project_id=$1 AND state<>'deleted' AND (owner_id=$2 OR $3)
	)
	SELECT id,title,parent_id,fork_revision,archived,owner_id,created_revision,feature_id
	FROM threads ORDER BY created_revision,id`, project, actor, audit)
	if err != nil {
		return index, err
	}
	defer rows.Close()
	for rows.Next() {
		var t DesignThreadItem
		var revision int
		if err := rows.Scan(&t.ID, &t.Title, &t.Parent, &t.Fork, &t.Archived, &t.Owner, &revision, &t.FeatureID); err != nil {
			return index, err
		}
		if t.ID == "" && !audit {
			t.Owner = actor
		}
		if !audit && main != "" {
			if t.ID == main {
				index.MainGeneration = revision
				continue
			}
			if t.Parent == main {
				t.Parent = ""
			}
		}
		index.Items = append(index.Items, t)
	}
	if err := rows.Err(); err != nil {
		return index, err
	}
	if main == "" {
		err = s.DB.QueryRowContext(ctx, `SELECT COALESCE((SELECT main_generation FROM design_rooms WHERE project_id=$1),0)`, project).Scan(&index.MainGeneration)
	} else {
		err = s.DB.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM design_turns WHERE project_id=$1 AND thread_id=$2)
			OR EXISTS(SELECT 1 FROM design_tickets WHERE project_id=$1 AND thread_id=$2)
			OR EXISTS(SELECT 1 FROM design_ticket_comments WHERE project_id=$1 AND thread_id=$2)`, project, main).Scan(&index.mainHasContent)
	}
	return index, err
}

func (i DesignThreadIndex) ApplyMain(room *DesignRoom) {
	room.MainGeneration = i.MainGeneration
	if i.Items[0].Owner != "operator" {
		room.MainHasContent = i.mainHasContent
	}
}

func (s *Store) DesignThreads(ctx context.Context, project string) ([]DesignThread, error) {
	idx, err := s.DesignThreadIndex(ctx, project, "operator", false)
	if err != nil {
		return nil, err
	}
	var threads []DesignThread
	for _, item := range idx.Items[1:] {
		threads = append(threads, item.DesignThread)
	}
	return threads, nil
}

package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"

	"agent-workbench/internal/shared"
)

// A build space groups private threads on one worker. Each thread still
// owns its checkout and review history.
type BuildSpace struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	WorkIDs []string `json:"work_ids"`
}

var ErrBuildSpaceConflict = errors.New("thread already belongs to another build space")

var ErrBuildSpaceWorker = errors.New("thread uses a different workspace worker")

func (s *Store) InBuildSpace(ctx context.Context, project, user, work string) (bool, error) {
	var found bool
	err := s.DB.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM build_space_work
		WHERE project_id=$1 AND user_id=$2 AND work_id=$3)`, project, user, work).Scan(&found)
	return found, err
}

func migrateBuildSpaces(ctx context.Context, tx *sql.Tx) error {
	for _, q := range []string{
		`CREATE TABLE build_spaces (
			project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
			user_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL,
			PRIMARY KEY(project_id,user_id,id)
		)`,
		`CREATE TABLE build_space_work (
			project_id TEXT NOT NULL, user_id TEXT NOT NULL, space_id TEXT NOT NULL,
			work_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
			PRIMARY KEY(project_id,user_id,work_id),
			FOREIGN KEY(project_id,user_id,space_id) REFERENCES build_spaces(project_id,user_id,id) ON DELETE CASCADE
		)`,
		`CREATE INDEX build_space_threads ON build_space_work(project_id,user_id,space_id,work_id)`,
	} {
		if _, err := tx.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) BuildSpaces(ctx context.Context, project, user string, owns func(shared.WorkItem) bool) ([]BuildSpace, error) {
	return readBuildSpaces(ctx, s.DB, project, user, "", owns)
}

// Check the current controller in the same snapshot as the associations.
// A handoff neither gives the new controller the old space's name nor leaves
// the old controller a link to the new controller's chat.
func readBuildSpaces(ctx context.Context, db interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}, project, user, id string, owns func(shared.WorkItem) bool) ([]BuildSpace, error) {
	rows, err := db.QueryContext(ctx, `SELECT s.id,s.name,w.metadata FROM build_spaces s
		LEFT JOIN build_space_work b ON b.project_id=s.project_id AND b.user_id=s.user_id AND b.space_id=s.id
		LEFT JOIN work_items w ON w.project_id=b.project_id AND w.id=b.work_id
		WHERE s.project_id=$1 AND s.user_id=$2 AND ($3='' OR s.id=$3)
		AND NOT EXISTS (SELECT 1 FROM deleted_resources WHERE kind='project' AND id=s.project_id)
		ORDER BY s.id,b.work_id`, project, user, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	spaces := []BuildSpace{}
	for rows.Next() {
		var key, name string
		var raw []byte
		if err := rows.Scan(&key, &name, &raw); err != nil {
			return nil, err
		}
		if len(spaces) == 0 || spaces[len(spaces)-1].ID != key {
			spaces = append(spaces, BuildSpace{ID: key, Name: name, WorkIDs: []string{}})
		}
		if raw == nil {
			continue
		}
		var item shared.WorkItem
		if err := json.Unmarshal(raw, &item); err != nil {
			return nil, err
		}
		profile := shared.ValidWorkspaceProfile(item.Kind)
		if profile && (item.WorkspaceID != "" || item.SpecificationPath != "") && owns(item) {
			space := &spaces[len(spaces)-1]
			space.WorkIDs = append(space.WorkIDs, item.ID)
		}
	}
	return spaces, rows.Err()
}

// SaveBuildSpace creates and attaches in one transaction. Only an explicit
// rename may change a name, so retrying a build cannot undo a later rename.
func (s *Store) SaveBuildSpace(ctx context.Context, project, user, id, name, work string, owns func(shared.WorkItem) bool) (BuildSpace, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return BuildSpace{}, err
	}
	defer tx.Rollback()
	if work == "" {
		_, err = tx.ExecContext(ctx, `UPDATE build_spaces SET name=$4 WHERE project_id=$1 AND user_id=$2 AND id=$3`, project, user, id, name)
	} else if name != "" {
		_, err = tx.ExecContext(ctx, `INSERT INTO build_spaces(project_id,user_id,id,name)
			SELECT id,$2,$3,$4 FROM projects WHERE id=$1
			AND NOT EXISTS (SELECT 1 FROM deleted_resources WHERE kind='project' AND id=$1)
			ON CONFLICT(project_id,user_id,id) DO UPDATE SET name=build_spaces.name`, project, user, id, name)
	} else {
		// Serialize concurrent first attachments, including to a space emptied
		// by a transfer. The upsert above takes the same row lock.
		_, err = tx.ExecContext(ctx, `UPDATE build_spaces SET name=name WHERE project_id=$1 AND user_id=$2 AND id=$3`, project, user, id)
	}
	if err != nil {
		return BuildSpace{}, err
	}
	attached := id
	var inserted bool
	if work != "" {
		err = tx.QueryRowContext(ctx, `INSERT INTO build_space_work(project_id,user_id,space_id,work_id)
			SELECT s.project_id,s.user_id,s.id,w.id FROM build_spaces s
			JOIN work_items w ON w.project_id=s.project_id AND w.id=$4
			WHERE s.project_id=$1 AND s.user_id=$2 AND s.id=$3
			ON CONFLICT DO NOTHING RETURNING space_id`, project, user, id, work).Scan(&attached)
		inserted = err == nil
		if errors.Is(err, sql.ErrNoRows) {
			err = tx.QueryRowContext(ctx, `SELECT space_id FROM build_space_work WHERE project_id=$1 AND user_id=$2 AND work_id=$3`, project, user, work).Scan(&attached)
			if errors.Is(err, sql.ErrNoRows) {
				return BuildSpace{}, ErrNotFound
			}
		}
		if err != nil {
			return BuildSpace{}, err
		}
	}
	// If this was a competing claim, check access against the actual space
	// before reporting a conflict. An old link may have outlived a handoff.
	var anchor, incoming shared.WorkItem
	spaces, err := readBuildSpaces(ctx, tx, project, user, attached, func(item shared.WorkItem) bool {
		if !owns(item) {
			return false
		}
		// Older spaces can span workers. Keep their threads intact and use
		// the oldest remaining thread (then work ID) for new agents.
		if item.ID == work {
			incoming = item
		} else if anchor.ID == "" || item.CreatedAt.Before(anchor.CreatedAt) {
			anchor = item
		}
		return true
	})
	if err != nil {
		return BuildSpace{}, err
	}
	// Roll back both the attachment and any provisional workspace if the
	// selected thread is unavailable or somebody else controls it.
	if len(spaces) == 0 || (work != "" && !slices.Contains(spaces[0].WorkIDs, work)) {
		return BuildSpace{}, ErrNotFound
	}
	if attached != id {
		return BuildSpace{}, ErrBuildSpaceConflict
	}
	if inserted && anchor.ID != "" && anchor.WorkspaceID != incoming.WorkspaceID {
		// Replaced workers and transferred chats resume on the current
		// controller's Project Agent, even before the next message.
		for _, item := range []shared.WorkItem{anchor, incoming} {
			if item.AutomaticWorker || (item.ChatOwnerID != "" && item.ChatOwnerID != user) {
				continue
			}
			var deleted bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM deleted_resources WHERE kind='workspace' AND id=$1)`, item.WorkspaceID).Scan(&deleted); err != nil {
				return BuildSpace{}, err
			}
			if !deleted {
				return BuildSpace{}, ErrBuildSpaceWorker
			}
		}
	}
	return spaces[0], tx.Commit()
}

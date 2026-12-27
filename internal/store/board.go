package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"agent-workbench/internal/shared"
)

var ErrBoardConflict = errors.New("board revision conflict")

// BoardItem stores user-visible planning metadata separately from execution.
// Mutable ticket descriptions are separate from immutable execution instructions.
type BoardItem struct {
	DesignThreadDeleted bool              `json:"design_thread_deleted,omitempty"`
	DesignThreadID      string            `json:"design_thread_id,omitempty"`
	DesignTicketID      string            `json:"design_ticket_id,omitempty"`
	Number              int               `json:"number,omitempty"`
	OwnerID             string            `json:"owner_id,omitempty"`
	Owner               string            `json:"owner,omitempty"`
	Priority            string            `json:"priority,omitempty"`
	RequireDependencies bool              `json:"require_dependencies,omitempty"`
	Dependencies        []string          `json:"dependencies,omitempty"`
	DependencyModes     map[string]string `json:"dependency_modes,omitempty"`
	Description         *string           `json:"description,omitempty"`
	ArchivedFrom        string            `json:"archived_from,omitempty"`
	ID                  string            `json:"id"`
	ProjectID           string            `json:"project_id"`
	Revision            int               `json:"revision"`
	Stage               string            `json:"stage"`
	ExecutionState      string            `json:"execution_state"`
	Title               string            `json:"title,omitempty"`
	Source              *BoardSource      `json:"source,omitempty"`
}

// Old required links gate dispatch. Explicit modes can instead allow an
// implementation against a stub and wait for the dependency at integration.
func (b BoardItem) DependencyMode(id string) string {
	if mode := b.DependencyModes[id]; mode != "" {
		return mode
	}
	if b.RequireDependencies {
		return "decision"
	}
	return "related"
}

type BoardSource struct {
	Description  *string `json:"description,omitempty"`
	ConnectionID string  `json:"connection_id"`
	Repository   string  `json:"repository"`
	Number       int     `json:"number"`
	URL          string  `json:"url"`
	Title        string  `json:"title"`
	State        string  `json:"state"`
	SyncedAt     string  `json:"synced_at"`
	Error        string  `json:"error,omitempty"`
}

func BoardStage(state string) string {
	switch state {
	case "in_progress", "running", "submitting", "dispatching", "blocked", "cancel_requested":
		return "running"
	case "awaiting_review":
		return "review"
	case "completed", "accepted", "closed":
		return "done"
	}
	return "planned"
}
func ValidBoardStage(stage string) bool {
	return stage == "planned" || stage == "running" || stage == "review" || stage == "done" || stage == "archived"
}
func (b BoardItem) Effective(work shared.WorkItem) BoardItem {
	b.ID = work.ID
	b.ProjectID = work.ProjectID
	stage := BoardStage(work.State)
	// A finished review overrides manual placement but preserves the archive.
	if b.Stage == "archived" {
		if stage == "done" {
			b.ArchivedFrom = "done"
		}
	} else if stage == "done" || b.Stage == "" || b.ExecutionState != work.State {
		b.Stage = stage
	}
	b.ExecutionState = work.State
	return b
}
func (b BoardItem) RemoteState() string {
	if b.Stage == "done" || (b.Stage == "archived" && b.ArchivedFrom == "done") {
		return "closed"
	}
	return "open"
}
func (b BoardItem) Dirty() bool {
	return b.Source != nil && (b.Title != b.Source.Title || b.RemoteState() != b.Source.State || (b.Description != nil && (b.Source.Description == nil || *b.Description != *b.Source.Description)))
}
func (s *Store) HasBoardItem(ctx context.Context, project, id string) (bool, error) {
	var published bool
	err := s.DB.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM board_items WHERE project_id=$1 AND id=$2)`, project, id).Scan(&published)
	return published, err
}

func (s *Store) BoardItem(ctx context.Context, project, id string) (BoardItem, error) {
	items, err := s.BoardItems(ctx, project, id)
	if err != nil {
		return BoardItem{}, err
	}
	return items[0], nil
}

// BoardItems reads one page in the caller's order, including work that has
// no planning metadata. Only the author can see a private design source.
func (s *Store) BoardItems(ctx context.Context, project string, ids ...string) ([]BoardItem, error) {
	items := make([]BoardItem, len(ids))
	if len(ids) == 0 {
		return items, nil
	}
	values := make([]string, len(ids))
	args := make([]any, len(ids)+1)
	args[0] = project
	for i, id := range ids {
		values[i] = fmt.Sprintf("(%d,$%d)", i, i+2)
		args[i+1] = id
	}
	requested := `WITH requested(pos,id) AS (VALUES ` + strings.Join(values, ",") + `)`
	rows, err := s.DB.QueryContext(ctx, requested+`
		SELECT w.pos, b.metadata, COALESCE(r.number,0), COALESCE(t.id,''), COALESCE(t.thread_id,''),
		       COALESCE(d.state='deleted',false), COALESCE(d.owner_id,'operator')
		FROM requested w
		LEFT JOIN board_items b ON b.project_id=$1 AND b.id=w.id
		LEFT JOIN work_references r ON r.project_id=$1 AND r.work_id=w.id
		LEFT JOIN design_tickets t ON t.project_id=b.project_id AND t.work_id=b.id AND t.work_id<>''
		LEFT JOIN design_threads d ON d.project_id=t.project_id AND d.id=t.thread_id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	viewer, scoped := ctx.Value(workspaceViewerKey{}).(string)
	if !scoped || viewer == shared.SubscriptionIdentity("local", "operator") {
		viewer = "operator"
	}
	needsReferences := false
	for rows.Next() {
		var i, number int
		var metadata []byte
		var ticketID, thread, owner string
		var deleted bool
		if err := rows.Scan(&i, &metadata, &number, &ticketID, &thread, &deleted, &owner); err != nil {
			return nil, err
		}
		item := BoardItem{ID: ids[i], ProjectID: project}
		if metadata != nil {
			if err := json.Unmarshal(metadata, &item); err != nil {
				return nil, err
			}
		}
		if owner == "" || owner != viewer {
			ticketID, thread, deleted = "", "", false
		} else if personalMain(thread) {
			thread = ""
		}
		item.DesignTicketID, item.DesignThreadID, item.DesignThreadDeleted = ticketID, thread, deleted
		needsReferences = needsReferences || number == 0
		item.Number = number
		items[i] = item
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	// Finish reading before taking the project lock on SQLite's single connection.
	if needsReferences {
		if err := s.allocateWorkReferences(ctx, requested, args, items); err != nil {
			return nil, err
		}
	}
	return items, nil
}

type boardWriter interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

func (s *Store) SaveBoardItem(ctx context.Context, item BoardItem, expected int) error {
	return s.saveBoardItem(ctx, s.DB, item, expected)
}
func (s *Store) saveBoardItem(ctx context.Context, db boardWriter, item BoardItem, expected int) error {
	item.Revision = expected + 1
	b, err := json.Marshal(item)
	if err != nil {
		return err
	}
	if expected == 0 {
		res, err := db.ExecContext(ctx, `INSERT INTO board_items(id,project_id,revision,metadata) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING`, item.ID, item.ProjectID, item.Revision, string(b))
		if err != nil {
			return err
		}
		n, _ := res.RowsAffected()
		if n != 1 {
			return ErrBoardConflict
		}
		return nil
	}
	res, err := db.ExecContext(ctx, `UPDATE board_items SET revision=$1,metadata=$2 WHERE id=$3 AND project_id=$4 AND revision=$5`, item.Revision, string(b), item.ID, item.ProjectID, expected)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n != 1 {
		return ErrBoardConflict
	}
	return nil
}

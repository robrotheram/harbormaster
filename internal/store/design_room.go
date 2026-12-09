package store

import (
	"agent-workbench/internal/shared"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
)

func migrateDesignRooms(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `CREATE TABLE design_rooms(project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, revision INTEGER NOT NULL, scene TEXT NOT NULL)`)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `CREATE TABLE design_handoffs(project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, revision INTEGER NOT NULL, work_id TEXT NOT NULL, approved_by TEXT NOT NULL, PRIMARY KEY(project_id,revision))`)
	return err
}

func migrateDesignReports(ctx context.Context, tx *sql.Tx) error {
	for _, column := range []string{"report TEXT NOT NULL DEFAULT ''", "report_revision INTEGER NOT NULL DEFAULT 0"} {
		if _, err := tx.ExecContext(ctx, "ALTER TABLE design_rooms ADD COLUMN "+column); err != nil {
			return err
		}
	}
	return nil
}

func migrateDesignDiscussion(ctx context.Context, tx *sql.Tx) error {
	for _, q := range []string{
		"ALTER TABLE design_rooms ADD COLUMN brief TEXT NOT NULL DEFAULT ''",
		"ALTER TABLE design_rooms ADD COLUMN architecture TEXT NOT NULL DEFAULT 'null'",
		"CREATE TABLE design_turns(project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, revision INTEGER NOT NULL, exchange TEXT NOT NULL, PRIMARY KEY(project_id,revision))",
	} {
		if _, err := tx.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	return nil
}

type DesignRoom struct {
	MainHasContent   bool                    `json:"main_has_content"`
	MainGeneration   int                     `json:"main_generation,omitempty"`
	OverviewTitle    string                  `json:"overview_title"`
	Diagrams         []DesignView            `json:"diagrams,omitempty"`
	Brief            string                  `json:"brief,omitempty"`
	Architecture     *shared.DesignDiagram   `json:"architecture,omitempty"`
	Turns            []shared.DesignExchange `json:"turns,omitempty"`
	Report           string                  `json:"report"`
	ReportRevision   int                     `json:"report_revision"`
	Project          string                  `json:"project_id"`
	Revision         int                     `json:"revision"`
	Elements         json.RawMessage         `json:"elements"`
	WorkID           string                  `json:"work_id,omitempty"`
	ApprovedRevision int                     `json:"approved_revision,omitempty"`
}

func (s *Store) DesignRoom(ctx context.Context, project string, knownRevision int) (DesignRoom, error) {
	return s.DesignThreadRoom(ctx, project, "", knownRevision)
}

func (s *Store) DesignThreadRoom(ctx context.Context, project, thread string, knownRevision int) (DesignRoom, error) {
	room := DesignRoom{Project: project, OverviewTitle: "Overview"}
	var scene, diagram string
	err := s.DB.QueryRowContext(ctx, `SELECT main_generation,
        (brief<>'' OR EXISTS(SELECT 1 FROM design_turns WHERE project_id=$1 AND thread_id='')
          OR EXISTS(SELECT 1 FROM design_tickets WHERE project_id=$1 AND thread_id='')
          OR EXISTS(SELECT 1 FROM design_ticket_comments WHERE project_id=$1 AND thread_id='')),
        overview_title,brief,architecture,report,report_revision,revision,CASE WHEN revision=$2 THEN '[]' ELSE scene END,COALESCE((SELECT MAX(revision) FROM design_handoffs WHERE project_id=$1),0),COALESCE((SELECT work_id FROM design_handoffs WHERE project_id=$1 ORDER BY revision DESC LIMIT 1),'') FROM design_rooms WHERE project_id=$1`, project, knownRevision).Scan(&room.MainGeneration, &room.MainHasContent, &room.OverviewTitle, &room.Brief, &diagram, &room.Report, &room.ReportRevision, &room.Revision, &scene, &room.ApprovedRevision, &room.WorkID)
	if errors.Is(err, sql.ErrNoRows) && thread == "" {
		room.Elements = json.RawMessage("[]")
		return room, nil
	}
	if err != nil {
		return room, err
	}
	if thread != "" {
		err = s.DB.QueryRowContext(ctx, designLineage+`SELECT COALESCE((SELECT d.brief FROM lineage l JOIN design_turns d ON d.project_id=l.project_id AND d.thread_id=l.id AND d.revision<l.ceiling WHERE d.brief<>'' ORDER BY d.revision DESC LIMIT 1),'') FROM design_threads WHERE project_id=$1 AND id=$2 AND state<>'deleted'`, project, thread, room.Revision+1).Scan(&room.Brief)
		if err != nil {
			return room, err
		}
	}
	room.Elements = json.RawMessage(scene)
	if err = json.Unmarshal([]byte(diagram), &room.Architecture); err != nil {
		return room, err
	}
	if room.Revision != knownRevision {
		room.Diagrams, err = s.designViews(ctx, project)
		if err != nil {
			return room, err
		}
		if err == nil {
			room.Turns, err = s.ThreadDiscussion(ctx, project, thread, room.Revision+1)
		}
	}
	return room, err
}

// Save exactly the revision the editor observed. A losing writer reconciles
// element versions (including tombstones) before retrying.
func (s *Store) SaveDesignRoom(ctx context.Context, project string, revision int, scene json.RawMessage) (bool, error) {
	var result sql.Result
	var err error
	if revision == 0 {
		result, err = s.DB.ExecContext(ctx, `INSERT INTO design_rooms(project_id,revision,scene) VALUES($1,1,$2) ON CONFLICT(project_id) DO UPDATE SET revision=1,scene=excluded.scene WHERE design_rooms.revision=0 AND design_rooms.overview_title<>''`, project, string(scene))
	} else {
		result, err = s.DB.ExecContext(ctx, `UPDATE design_rooms SET revision=revision+1,scene=$1 WHERE project_id=$2 AND revision=$3 AND overview_title<>''`, string(scene), project, revision)
	}
	if err != nil {
		return false, err
	}
	rows, err := result.RowsAffected()
	return rows == 1, err
}

// Apply the pending edit and its conversation receipt at the same revision.
func (s *Store) ApplyDesignDiagram(ctx context.Context, project string, revision int, scene json.RawMessage) (shared.DesignExchange, error) {
	var turn shared.DesignExchange
	var previous string
	err := s.DB.QueryRowContext(ctx, "SELECT scene FROM design_rooms WHERE project_id=$1 AND revision=$2 AND architecture<>'null'", project, revision).Scan(&previous)
	if err != nil {
		return turn, err
	}
	if scene == nil {
		var raw string
		err = s.DB.QueryRowContext(ctx, "SELECT architecture FROM design_rooms WHERE project_id=$1 AND revision=$2 AND architecture<>'null'", project, revision).Scan(&raw)
		if err != nil {
			return turn, err
		}
		var patch shared.DesignDiagram
		if err = json.Unmarshal([]byte(raw), &patch); err != nil {
			return turn, err
		}
		updated, err := editDesignScene(previous, &patch)
		if err != nil {
			return turn, err
		}
		scene = json.RawMessage(updated)
	}
	change, err := boardChanges([]byte(previous), scene)
	if err != nil {
		return turn, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return turn, err
	}
	defer tx.Rollback()
	var next int
	err = tx.QueryRowContext(ctx, "UPDATE design_rooms SET revision=revision+1,scene=$1,architecture='null' WHERE project_id=$2 AND revision=$3 AND architecture<>'null' RETURNING revision", string(scene), project, revision).Scan(&next)
	if err != nil {
		return turn, err
	}
	var raw string
	err = tx.QueryRowContext(ctx, "SELECT exchange FROM design_turns WHERE project_id=$1 ORDER BY revision DESC LIMIT 1", project).Scan(&raw)
	if err != nil {
		return turn, err
	}
	if err = json.Unmarshal([]byte(raw), &turn); err != nil {
		return turn, err
	}
	turn.Board = change
	data, err := json.Marshal(turn)
	if err != nil {
		return turn, err
	}
	if _, err = tx.ExecContext(ctx, "UPDATE design_turns SET exchange=$1 WHERE project_id=$2 AND revision=$3", string(data), project, turn.Revision); err != nil {
		return turn, err
	}
	return turn, tx.Commit()
}

// Bound labels belong to their shape or arrow. Exclude collaboration metadata
// so reindexing or repairing a reverse binding doesn't report a visual edit.
func boardChanges(before, after []byte) (*shared.BoardChange, error) {
	type element struct {
		ID, ContainerID, Type, Text, OriginalText, BackgroundColor string
		StartBinding, EndBinding                                   *struct{ ElementID string }
		Points                                                     [][]float64
		X, Y, Width, Height                                        float64
		IsDeleted                                                  bool
	}
	var old, current []element
	if err := json.Unmarshal(before, &old); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(after, &current); err != nil {
		return nil, err
	}
	previous := map[string]element{}
	byID := map[string]element{}
	for _, e := range old {
		previous[e.ID] = e
	}
	for _, e := range current {
		byID[e.ID] = e
	}
	changed := map[string]bool{}
	for _, e := range current {
		prior, exists := previous[e.ID]
		if (e.IsDeleted && (!exists || prior.IsDeleted)) || reflect.DeepEqual(prior, e) {
			continue
		}
		id := e.ID
		if e.ContainerID != "" {
			id = e.ContainerID
		}
		changed[id] = true
	}
	for _, e := range old {
		if _, present := byID[e.ID]; !e.IsDeleted && !present {
			id := e.ID
			if e.ContainerID != "" {
				id = e.ContainerID
			}
			changed[id] = true
		}
	}
	result := &shared.BoardChange{Status: "applied"}
	for id := range changed {
		if e, ok := byID[id]; ok && !e.IsDeleted {
			result.Elements = append(result.Elements, id)
		} else {
			result.Removed++
		}
	}
	slices.Sort(result.Elements)
	return result, nil
}

func (s *Store) RecordDesignHandoff(ctx context.Context, project string, revision int, workID, actor string) error {
	_, err := s.DB.ExecContext(ctx, `INSERT INTO design_handoffs(project_id,revision,work_id,approved_by) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, project, revision, workID, actor)
	return err
}

// Board edits advance the room revision without invalidating a report draft.
func (s *Store) SaveDesignReport(ctx context.Context, project string, base int, markdown string) (int, error) {
	var revision int
	if base == 0 {
		err := s.DB.QueryRowContext(ctx, `INSERT INTO design_rooms(project_id,scene,revision,report_revision,report) VALUES($1,'[]',1,1,$2)
 ON CONFLICT(project_id) DO UPDATE SET revision=design_rooms.revision+1,report_revision=1,report=excluded.report WHERE design_rooms.report_revision=0 RETURNING revision`, project, markdown).Scan(&revision)
		return revision, err
	}
	err := s.DB.QueryRowContext(ctx, `UPDATE design_rooms SET report=$1,report_revision=report_revision+1,revision=revision+1 WHERE project_id=$2 AND report_revision=$3 RETURNING revision`, markdown, project, base).Scan(&revision)
	return revision, err
}

func (s *Store) DesignDiscussion(ctx context.Context, project string, before int) ([]shared.DesignExchange, error) {
	return s.ThreadDiscussion(ctx, project, "", before)
}

func (s *Store) ThreadDiscussion(ctx context.Context, project, thread string, before int) ([]shared.DesignExchange, error) {
	rows, err := s.DB.QueryContext(ctx, designLineage+`SELECT d.revision,d.exchange,'','','','' FROM lineage l JOIN design_turns d ON d.project_id=l.project_id AND d.thread_id=l.id AND d.revision<l.ceiling
        UNION ALL SELECT c.revision,'',t.id,t.title,c.author,c.body FROM lineage l JOIN design_ticket_comments c ON c.project_id=l.project_id AND c.thread_id=l.id AND c.revision<l.ceiling
        JOIN design_tickets t ON t.project_id=c.project_id AND t.id=c.ticket_id ORDER BY revision DESC LIMIT 12`, project, thread, before)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	turns := []shared.DesignExchange{}
	for rows.Next() {
		var raw string
		var turn shared.DesignExchange
		var task shared.DesignTaskReference
		if err = rows.Scan(&turn.Revision, &raw, &task.ID, &task.Title, &turn.Author, &turn.Question); err != nil {
			return nil, err
		}
		if task.ID != "" {
			turn.ReplyToTask = &task
		} else if err = json.Unmarshal([]byte(raw), &turn); err != nil {
			return nil, err
		}
		turns = append(turns, turn)
	}
	slices.Reverse(turns)
	return turns, rows.Err()
}

// Serialize exchanges while allowing people to keep sketching during inference.
func (s *Store) SaveDesignTurn(ctx context.Context, project string, base int, actor, question string, reply shared.DesignReply, editRequested bool) (shared.DesignExchange, error) {
	var views []DesignView
	if reply.Source != nil {
		views = []DesignView{{Source: *reply.Source}}
	}
	return s.SaveDesignViewTurn(ctx, project, base, actor, question, reply, editRequested, "", views, "")
}

func (s *Store) SaveDesignViewTurn(ctx context.Context, project string, base int, actor, question string, reply shared.DesignReply, editRequested bool, diagramID string, views []DesignView, thread string) (shared.DesignExchange, error) {
	turn := shared.DesignExchange{DiagramID: diagramID, BaseRevision: base, Author: actor, Question: question, Reply: reply.Proposal, FollowUp: reply.FollowUp}
	turn.Board = &shared.BoardChange{Status: "discussion"}
	if reply.Diagram != nil {
		turn.Board.Status = "pending"
	} else if editRequested {
		turn.Board.Status = "unchanged"
	}
	diagram, err := json.Marshal(reply.Diagram)
	if err != nil {
		return turn, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return turn, err
	}
	defer tx.Rollback()
	var scene, overviewTitle string
	err = tx.QueryRowContext(ctx, `INSERT INTO design_rooms(project_id,revision,scene,brief,architecture) VALUES($1,1,'[]',$2,$3)
 ON CONFLICT(project_id) DO UPDATE SET revision=design_rooms.revision+1,brief=CASE WHEN $4='' THEN excluded.brief ELSE design_rooms.brief END,architecture=CASE WHEN excluded.architecture='null' THEN design_rooms.architecture ELSE excluded.architecture END RETURNING revision,scene,overview_title`, project, reply.Brief, string(diagram), thread).Scan(&turn.Revision, &scene, &overviewTitle)
	if err != nil {
		return turn, err
	}
	var newerDiscussion bool
	if err = tx.QueryRowContext(ctx, `SELECT EXISTS (
		SELECT 1 FROM design_rooms WHERE project_id=$1 AND $3='' AND main_generation>$2
        UNION ALL SELECT 1 FROM design_turns WHERE project_id=$1 AND revision>$2 AND thread_id=$3
		UNION ALL SELECT 1 FROM design_ticket_comments WHERE project_id=$1 AND revision>$2 AND thread_id=$3
	)`, project, base, thread).Scan(&newerDiscussion); err != nil {
		return turn, err
	}
	if newerDiscussion || base >= turn.Revision {
		return turn, sql.ErrNoRows
	}
	if reply.Source != nil {
		if base != turn.Revision-1 {
			return turn, sql.ErrNoRows
		}
		for i, view := range views {
			if overviewTitle == "" && diagramID == "" && view.Title == "" {
				view.Title = "Overview"
			}
			switch {
			case view.Title != "":
				var id string
				id, err = insertDesignView(ctx, tx, project, view.Title, view.Source, turn.Revision, i)
				turn.NewDiagrams = append(turn.NewDiagrams, id)
				if i == 0 {
					turn.DiagramID = id
				}
			case diagramID != "":
				err = updateDesignView(ctx, tx, project, diagramID, view.Source)
			default:
				_, err = tx.ExecContext(ctx, "UPDATE design_rooms SET scene=$1,architecture='null' WHERE project_id=$2", string(SourceScene(view.Source, turn.Revision)), project)
			}
			if err != nil {
				return turn, err
			}
		}
		turn.Board = &shared.BoardChange{Status: "applied", Elements: []string{"board"}}
	} else if reply.Diagram != nil {
		if overviewTitle == "" || IsSourceScene([]byte(scene)) {
			return turn, sql.ErrNoRows
		}
		updated, err := editDesignScene(scene, reply.Diagram)
		if err != nil {
			return turn, err
		}
		if len(updated) > 1<<20 {
			return turn, errors.New("design scene exceeds size limit")
		}
		turn.Board, err = boardChanges([]byte(scene), []byte(updated))
		if err != nil {
			return turn, err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE design_rooms SET scene=$1,architecture='null' WHERE project_id=$2", updated, project); err != nil {
			return turn, err
		}
	}
	if err := insertDesignExchange(ctx, tx, project, thread, reply.Brief, turn); err != nil {
		return turn, err
	}
	return turn, tx.Commit()
}

// A human comment appends to the room without changing the diagram or its brief.
func (s *Store) PostDesignComment(ctx context.Context, project, author, message, thread string) (shared.DesignExchange, error) {
	turn := shared.DesignExchange{Author: author, Question: message}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return turn, err
	}
	defer tx.Rollback()
	err = tx.QueryRowContext(ctx, `INSERT INTO design_rooms(project_id,revision,scene) VALUES($1,1,'[]')
 ON CONFLICT(project_id) DO UPDATE SET revision=design_rooms.revision+1 RETURNING revision`, project).Scan(&turn.Revision)
	if err != nil {
		return turn, err
	}
	if err := insertDesignExchange(ctx, tx, project, thread, "", turn); err != nil {
		return turn, err
	}
	return turn, tx.Commit()
}

func insertDesignExchange(ctx context.Context, tx *sql.Tx, project, thread, brief string, turn shared.DesignExchange) error {
	data, err := json.Marshal(turn)
	if err != nil {
		return err
	}
	err = tx.QueryRowContext(ctx, "INSERT INTO design_turns(project_id,revision,exchange,thread_id,brief) SELECT $1,$2,$3,$4,$5 WHERE $4='' OR EXISTS(SELECT 1 FROM design_threads WHERE project_id=$1 AND id=$4 AND state<>'deleted') RETURNING revision", project, turn.Revision, string(data), thread, brief).Scan(&turn.Revision)
	if err == nil && thread != "" {
		if title := designQuestionTitle(turn.Question); title != "" {
			_, err = tx.ExecContext(ctx, "UPDATE design_threads SET display_title=$1 WHERE project_id=$2 AND id=$3 AND title='' AND display_title IS NULL", title, project, thread)
		}
	}
	return err
}

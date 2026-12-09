package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"agent-workbench/internal/shared"
)

type DesignTicket struct {
	ID          string                `json:"id"`
	Title       string                `json:"title"`
	Description string                `json:"description"`
	Author      string                `json:"author,omitempty"`
	Section     string                `json:"section,omitempty"`
	Version     int                   `json:"version"`
	Comments    []DesignTicketComment `json:"comments,omitempty"`
	WorkID      string                `json:"work_id,omitempty"`
}

func migrateDesignTickets(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `CREATE TABLE design_tickets (
		project_id TEXT NOT NULL REFERENCES design_rooms(project_id) ON DELETE CASCADE,
		id TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
		position INTEGER NOT NULL, work_id TEXT NOT NULL DEFAULT '', PRIMARY KEY(project_id,id))`)
	return err
}

type DesignTicketComment struct {
	ID     string `json:"id"`
	Author string `json:"author"`
	Text   string `json:"text"`
}

func migrateDesignTicketReview(ctx context.Context, tx *sql.Tx) error {
	for _, q := range []string{
		"ALTER TABLE design_tickets ADD COLUMN author TEXT NOT NULL DEFAULT ''",
		"ALTER TABLE design_tickets ADD COLUMN section TEXT NOT NULL DEFAULT ''",
		"ALTER TABLE design_tickets ADD COLUMN version INTEGER NOT NULL DEFAULT 1",
		"CREATE INDEX design_ticket_work ON design_tickets(project_id,work_id) WHERE work_id<>''",
		`CREATE TABLE design_ticket_comments (
			project_id TEXT NOT NULL,ticket_id TEXT NOT NULL,id TEXT NOT NULL,author TEXT NOT NULL,
			body TEXT NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(project_id,ticket_id,id),
			FOREIGN KEY(project_id,ticket_id) REFERENCES design_tickets(project_id,id) ON DELETE CASCADE)`,
	} {
		if _, err := tx.ExecContext(ctx, q); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) DesignTickets(ctx context.Context, project string) ([]DesignTicket, error) {
	return s.readDesignTickets(ctx, "", project)
}

func (s *Store) ThreadTickets(ctx context.Context, project, thread string, before int) ([]DesignTicket, error) {
	return s.readDesignTickets(ctx, designLineage, project, thread, before)
}

func (s *Store) readDesignTickets(ctx context.Context, prefix string, args ...any) ([]DesignTicket, error) {
	query := prefix + `SELECT t.id,t.title,t.description,t.work_id,t.author,t.section,t.version,c.id,c.author,c.body
        FROM design_tickets t LEFT JOIN design_ticket_comments c ON c.project_id=t.project_id AND c.ticket_id=t.id `
	if prefix != "" {
		query += ` AND EXISTS(SELECT 1 FROM lineage WHERE id=c.thread_id AND c.revision<ceiling) `
	}
	query += " WHERE t.project_id=$1 "
	if prefix != "" {
		query += ` AND EXISTS(SELECT 1 FROM lineage WHERE id=t.thread_id AND t.created_revision<ceiling AND (t.created_revision>0 OR id=$2)) `
	}
	rows, err := s.DB.QueryContext(ctx, query+" ORDER BY t.position,t.id,c.revision", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var tickets []DesignTicket
	for rows.Next() {
		var t DesignTicket
		var id, author, body sql.NullString
		if err := rows.Scan(&t.ID, &t.Title, &t.Description, &t.WorkID, &t.Author, &t.Section, &t.Version, &id, &author, &body); err != nil {
			return nil, err
		}
		if len(tickets) == 0 || tickets[len(tickets)-1].ID != t.ID {
			tickets = append(tickets, t)
		}
		if id.Valid {
			last := &tickets[len(tickets)-1]
			last.Comments = append(last.Comments, DesignTicketComment{id.String, author.String, body.String})
		}
	}
	return tickets, rows.Err()
}

func insertDesignTicket(ctx context.Context, tx *sql.Tx, project, thread string, t DesignTicket) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO design_tickets(project_id,id,title,description,section,author,thread_id,created_revision,position)
		VALUES($1,$2,$3,$4,$5,$6,$7,(SELECT revision FROM design_rooms WHERE project_id=$1),(SELECT COALESCE(MAX(position),-1)+1 FROM design_tickets WHERE project_id=$1))`,
		project, t.ID, t.Title, t.Description, t.Section, t.Author, thread)
	return err
}

// Planned work belongs to the whole project. Draft suggestions belong to
// the thread where they were made and forks which include that exchange.
const coveredDesignTasks = ` FROM design_tickets t WHERE t.project_id=$1 AND
    (t.work_id<>'' OR EXISTS(SELECT 1 FROM lineage WHERE id=t.thread_id AND t.created_revision<ceiling AND (t.created_revision>0 OR id=$2)))`

func (s *Store) CoveredDesignTitles(ctx context.Context, project, thread string, before int) ([]string, error) {
	rows, err := s.DB.QueryContext(ctx, designLineage+"SELECT t.title"+coveredDesignTasks+" ORDER BY t.position", project, thread, before)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var titles []string
	for rows.Next() {
		var title string
		if err = rows.Scan(&title); err != nil {
			return nil, err
		}
		titles = append(titles, title)
	}
	return titles, rows.Err()
}

// Additional suggestions leave the team's drafts, review threads and issued tickets intact.
func (s *Store) SaveDesignTickets(ctx context.Context, project string, revision int, actor, question string, tickets []DesignTicket, thread string) (int, error) {
	turn := shared.DesignExchange{BaseRevision: revision, Author: actor, Question: question}
	var summaries []string
	err := s.changeDesignView(ctx, project, revision, func(tx *sql.Tx, next int) error {
		turn.Revision = next
		for _, t := range tickets {
			var exists bool
			if err := tx.QueryRowContext(ctx, designLineage+"SELECT EXISTS(SELECT 1"+coveredDesignTasks+" AND LOWER(t.title)=LOWER($4))", project, thread, next+1, t.Title).Scan(&exists); err != nil {
				return err
			}
			if exists {
				continue
			}
			t.ID = shared.NewID("suggest_")
			if err := insertDesignTicket(ctx, tx, project, thread, t); err != nil {
				return err
			}
			turn.SuggestedTasks = append(turn.SuggestedTasks, t.ID)
			summaries = append(summaries, "### "+t.Title+"\n"+t.Description)
		}
		turn.Reply = strings.Join(summaries, "\n\n")
		if turn.Reply == "" {
			turn.Reply = "No additional tasks suggested."
		}
		return insertDesignExchange(ctx, tx, project, thread, "", turn)
	})
	return len(turn.SuggestedTasks), err
}

// All review writes lock the room first, in the same order as promotion.
func (s *Store) SaveDesignProposal(ctx context.Context, project string, proposal DesignTicket) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `INSERT INTO design_rooms(project_id,revision,scene) VALUES($1,1,'[]')
		ON CONFLICT(project_id) DO UPDATE SET revision=design_rooms.revision+1`, project); err != nil {
		return err
	}
	if proposal.Version == 0 {
		var existing DesignTicket
		err = tx.QueryRowContext(ctx, `SELECT title,description,section,author FROM design_tickets WHERE project_id=$1 AND id=$2`, project, proposal.ID).Scan(&existing.Title, &existing.Description, &existing.Section, &existing.Author)
		if err == nil {
			if existing.Title == proposal.Title && existing.Description == proposal.Description && existing.Author == proposal.Author && existing.Section == proposal.Section {
				return nil
			}
			return sql.ErrNoRows
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		err = insertDesignTicket(ctx, tx, project, "", proposal)
	} else {
		var version int
		err = tx.QueryRowContext(ctx, `UPDATE design_tickets SET title=$3,description=$4,section=$5,version=version+1
			WHERE project_id=$1 AND id=$2 AND version=$6 AND work_id='' RETURNING version`, project, proposal.ID, proposal.Title, proposal.Description, proposal.Section, proposal.Version).Scan(&version)
	}
	if err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) CommentDesignTicket(ctx context.Context, project, id string, c DesignTicketComment, thread string) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var rev int
	if err = tx.QueryRowContext(ctx, "UPDATE design_rooms SET revision=revision+1 WHERE project_id=$1 RETURNING revision", project).Scan(&rev); err != nil {
		return err
	}
	var stored DesignTicketComment
	err = tx.QueryRowContext(ctx, designLineage+`INSERT INTO design_ticket_comments(project_id,ticket_id,id,author,body,revision,thread_id)
		SELECT $1,$4,$5,$6,$7,$3,$2 WHERE EXISTS (SELECT 1 FROM design_tickets t JOIN lineage l ON l.project_id=t.project_id AND l.id=t.thread_id AND t.created_revision<l.ceiling AND (t.created_revision>0 OR l.id=$2) WHERE t.project_id=$1 AND t.id=$4)
		ON CONFLICT DO NOTHING RETURNING id`, project, thread, rev, id, c.ID, c.Author, c.Text).Scan(&stored.ID)
	if errors.Is(err, sql.ErrNoRows) {
		err = tx.QueryRowContext(ctx, `SELECT author,body FROM design_ticket_comments WHERE project_id=$1 AND ticket_id=$2 AND id=$3 AND thread_id=$4`, project, id, c.ID, thread).Scan(&stored.Author, &stored.Text)
		if err == nil && (stored.Author != c.Author || stored.Text != c.Text) {
			return sql.ErrNoRows
		}
		return err
	}
	if err != nil {
		return err
	}
	return tx.Commit()
}

// Serialize with refreshes and other team members creating the same ticket.
func (s *Store) CreateDesignTicket(ctx context.Context, project, id, actor string, now time.Time, expected *int) (string, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `UPDATE design_rooms SET revision=revision+1 WHERE project_id=$1`, project); err != nil {
		return "", err
	}
	in := shared.BoardCreate{ProjectID: project, Kind: "software", IdempotencyKey: "design/ticket/" + id}
	var version int
	var workID string
	err = tx.QueryRowContext(ctx, `SELECT title,description,work_id,version FROM design_tickets WHERE project_id=$1 AND id=$2`, project, id).Scan(&in.Title, &in.Description, &workID, &version)
	if err != nil || workID != "" {
		return workID, err
	}
	if expected != nil && *expected != version {
		return "", sql.ErrNoRows
	}
	task, _, err := s.createPlannedTaskTx(ctx, tx, in, actor, nil, now)
	if err != nil {
		return "", err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE design_tickets SET work_id=$3 WHERE project_id=$1 AND id=$2`, project, id, task.ID); err != nil {
		return "", err
	}
	return task.ID, tx.Commit()
}

package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"
)

func migrateReviewDiscussion(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `CREATE TABLE review_discussions (
 project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 work_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL, threads TEXT NOT NULL, PRIMARY KEY(project_id,work_id))`)
	return err
}

type ReviewMessage struct {
	Author     string    `json:"author"`
	Text       string    `json:"text"`
	At         time.Time `json:"at"`
	Resolution bool      `json:"resolution,omitempty"`
}
type ReviewLine struct {
	Side  string `json:"side"`
	Start int    `json:"start"`
	End   int    `json:"end"`
}
type ReviewThread struct {
	Finding     string          `json:"finding,omitempty"`
	Fingerprint string          `json:"fingerprint,omitempty"`
	ID          string          `json:"id"`
	Attempt     string          `json:"attempt"`
	Blocking    bool            `json:"blocking,omitempty"`
	Version     string          `json:"version,omitempty"`
	Path        string          `json:"path,omitempty"`
	Line        *ReviewLine     `json:"line,omitempty"`
	Messages    []ReviewMessage `json:"messages"`
	ResolvedBy  string          `json:"resolved_by,omitempty"`
}

func (s *Store) ReviewDiscussion(ctx context.Context, project, work string) ([]ReviewThread, int, error) {
	var data string
	var rev int
	err := s.DB.QueryRowContext(ctx, `SELECT threads,revision FROM review_discussions WHERE project_id=$1 AND work_id=$2`, project, work).Scan(&data, &rev)
	if errors.Is(err, sql.ErrNoRows) {
		return []ReviewThread{}, 0, nil
	}
	if err != nil {
		return nil, 0, err
	}
	var threads []ReviewThread
	if err = json.Unmarshal([]byte(data), &threads); err != nil {
		return nil, 0, err
	}
	if threads == nil {
		return nil, 0, errors.New("missing review discussion")
	}
	for _, thread := range threads {
		if thread.ID == "" || len(thread.Messages) == 0 || thread.Messages[0].Author == "" {
			return nil, 0, errors.New("incomplete review thread")
		}
	}
	return threads, rev, nil
}

var ErrDiscussionFull = errors.New("review discussion full")

// Concurrent control planes must never overwrite a teammate's update.
func (s *Store) SaveReviewDiscussion(ctx context.Context, project, work string, rev int, threads []ReviewThread) (bool, error) {
	data, err := json.Marshal(threads)
	if err != nil {
		return false, err
	}
	// Leave room for a short, attributed resolution for every open blocker.
	// Replies must never make the last available action impossible.
	size := len(data)
	for _, thread := range threads {
		if thread.Blocking && thread.ResolvedBy == "" {
			size += 1024
		}
	}
	if size > 512<<10 {
		return false, ErrDiscussionFull
	}
	var result sql.Result
	if rev == 0 {
		result, err = s.DB.ExecContext(ctx, `INSERT INTO review_discussions(project_id,work_id,revision,threads) VALUES($1,$2,1,$3) ON CONFLICT(project_id,work_id) DO NOTHING`, project, work, string(data))
	} else {
		result, err = s.DB.ExecContext(ctx, `UPDATE review_discussions SET revision=revision+1, threads=$3 WHERE project_id=$1 AND work_id=$2 AND revision=$4`, project, work, string(data), rev)
	}
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n == 1, err
}

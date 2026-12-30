package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"
	"time"

	"agent-workbench/internal/jsonmetadata"
	"agent-workbench/internal/shared"
)

var ErrProfileConflict = errors.New("profile revision conflict")
var ErrProfileInUse = errors.New("connection profile is in use")

func (s *Store) ConnectionProfile(ctx context.Context, id string) (shared.ConnectionProfile, error) {
	return jsonmetadata.Get[shared.ConnectionProfile](ctx, s.DB, `SELECT metadata FROM connection_profiles WHERE id=$1`, id)
}
func (s *Store) ConnectionProfiles(ctx context.Context) ([]shared.ConnectionProfile, error) {
	return jsonmetadata.Query[shared.ConnectionProfile](ctx, s.DB, `SELECT metadata FROM connection_profiles ORDER BY id`)
}

// Read the entire selection in one statement so revisions share a snapshot.
func (s *Store) ConnectionProfilesByID(ctx context.Context, ids []string) ([]shared.ConnectionProfile, error) {
	params := make([]string, len(ids))
	args := make([]any, len(ids))
	for i, id := range ids {
		params[i] = "$" + strconv.Itoa(i+1)
		args[i] = id
	}
	return jsonmetadata.Query[shared.ConnectionProfile](ctx, s.DB,
		`SELECT metadata FROM connection_profiles WHERE id IN (`+strings.Join(params, ",")+`) ORDER BY id`, args...)
}

func (s *Store) SaveConnectionProfile(ctx context.Context, p shared.ConnectionProfile, expected int) error {
	b, _ := json.Marshal(p)
	if expected == 0 {
		result, err := s.DB.ExecContext(ctx, `INSERT INTO connection_profiles(id,revision,metadata) VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING`, p.ID, p.Revision, string(b))
		if err != nil {
			return err
		}
		n, _ := result.RowsAffected()
		if n != 1 {
			return ErrProfileConflict
		}
		return nil
	}
	result, err := s.DB.ExecContext(ctx, `UPDATE connection_profiles SET revision=$1,metadata=$2 WHERE id=$3 AND revision=$4`, p.Revision, string(b), p.ID, expected)
	if err != nil {
		return err
	}
	n, _ := result.RowsAffected()
	if n != 1 {
		return ErrProfileConflict
	}
	return nil
}

// DeleteConnectionProfile keeps a tombstone so deleted seed profiles stay deleted.
func (s *Store) DeleteConnectionProfile(ctx context.Context, id string, expected int) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	rows, err := tx.QueryContext(ctx, `SELECT metadata FROM workspaces`)
	if err != nil {
		return err
	}
	for rows.Next() {
		var ref struct {
			ProfileID  string   `json:"connection_profile_id"`
			ProfileIDs []string `json:"connection_profile_ids"`
		}
		if err = jsonmetadata.Scan(rows, &ref); err != nil {
			rows.Close()
			return err
		}
		if ref.ProfileID == id || slices.Contains(ref.ProfileIDs, id) {
			rows.Close()
			return ErrProfileInUse
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM connection_profiles WHERE id=$1 AND revision=$2`, id, expected)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrProfileConflict
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO deleted_connection_profiles(id) VALUES($1) ON CONFLICT(id) DO NOTHING`, id); err != nil {
		return err
	}
	return tx.Commit()
}

// Upgrade only the original, unedited seed. Do not recreate deleted profiles,
// merge into administrator policies, or rewrite applied workspace snapshots.
func migrateDevelopmentRegistries(ctx context.Context, tx *sql.Tx) error {
	next := shared.DevelopmentConnectionProfile()
	old, err := jsonmetadata.Get[shared.ConnectionProfile](ctx, tx, `SELECT metadata FROM connection_profiles WHERE id=$1 AND revision=1`, next.ID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if old.ID != next.ID || old.Revision != 1 || !old.UpdatedAt.IsZero() ||
		old.Name != "Development allowlist" || old.Description != "Edit these approved destinations for development work." ||
		old.Policy.Mode != "allowlist" || !slices.Equal(old.Policy.Destinations, []string{"github.com:443", "registry.npmjs.org:443"}) {
		return nil
	}
	next.Revision = old.Revision + 1
	next.UpdatedAt = time.Now().UTC()
	b, err := json.Marshal(next)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE connection_profiles SET revision=$1,metadata=$2 WHERE id=$3 AND revision=1`, next.Revision, string(b), next.ID)
	return err
}

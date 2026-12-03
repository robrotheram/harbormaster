package store

import (
	"agent-workbench/internal/shared"
	"context"
	"database/sql"
)

var ErrSubscriptionInUse = &shared.CodedError{Status: shared.StatusConflict, Code: "SUBSCRIPTION_IN_USE"}

type AgentSubscription struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Provider   string `json:"provider"`
	Credential string `json:"-"`
}

func (s *Store) AgentSubscription(ctx context.Context, owner, id string) (AgentSubscription, error) {
	var v AgentSubscription
	err := s.DB.QueryRowContext(ctx, `SELECT id,name,provider,credential FROM agent_subscriptions WHERE owner=$1 AND id=$2`, owner, id).Scan(&v.ID, &v.Name, &v.Provider, &v.Credential)
	return v, err
}
func (s *Store) AgentSubscriptions(ctx context.Context, owner string) ([]AgentSubscription, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT id,name,provider,credential FROM agent_subscriptions WHERE owner=$1 ORDER BY name,id`, owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AgentSubscription{}
	for rows.Next() {
		var v AgentSubscription
		if err = rows.Scan(&v.ID, &v.Name, &v.Provider, &v.Credential); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
func (s *Store) SaveAgentSubscription(ctx context.Context, owner string, v AgentSubscription, create bool) error {
	if create {
		_, err := s.DB.ExecContext(ctx, `INSERT INTO agent_subscriptions(owner,id,name,provider,credential) VALUES($1,$2,$3,$4,$5)`, owner, v.ID, v.Name, v.Provider, v.Credential)
		return err
	}
	var res sql.Result
	var err error
	if v.Credential == "" {
		res, err = s.DB.ExecContext(ctx, `UPDATE agent_subscriptions SET name=$1 WHERE owner=$2 AND id=$3 AND provider=$4`, v.Name, owner, v.ID, v.Provider)
	} else {
		res, err = s.DB.ExecContext(ctx, `UPDATE agent_subscriptions SET name=$1,credential=$2 WHERE owner=$3 AND id=$4 AND provider=$5`, v.Name, v.Credential, owner, v.ID, v.Provider)
	}
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return sql.ErrNoRows
	}
	return nil
}
func (s *Store) WorkerAgentSubscription(ctx context.Context, workspace, provider string) (string, string, error) {
	var owner, id string
	err := s.DB.QueryRowContext(ctx, `SELECT owner,subscription_id FROM worker_agent_subscriptions WHERE workspace_id=$1 AND provider=$2`, workspace, provider).Scan(&owner, &id)
	return owner, id, err
}
func (s *Store) LoadAgentSubscription(ctx context.Context, owner, id, provider, workspace string) error {
	// The conditional upsert atomically prevents taking over another user's binding.
	res, err := s.DB.ExecContext(ctx, `INSERT INTO worker_agent_subscriptions(workspace_id,provider,owner,subscription_id) VALUES($1,$2,$3,$4) ON CONFLICT(workspace_id,provider) DO UPDATE SET subscription_id=excluded.subscription_id WHERE worker_agent_subscriptions.owner=excluded.owner`, workspace, provider, owner, id)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrSubscriptionInUse
	}
	return nil
}
func (s *Store) UnloadAgentSubscription(ctx context.Context, owner, provider, workspace string) error {
	_, err := s.DB.ExecContext(ctx, `DELETE FROM worker_agent_subscriptions WHERE workspace_id=$1 AND provider=$2 AND owner=$3`, workspace, provider, owner)
	return err
}
func (s *Store) DeleteAgentSubscription(ctx context.Context, owner, id string) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `DELETE FROM worker_agent_subscriptions WHERE owner=$1 AND subscription_id=$2`, owner, id); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM agent_subscription_defaults WHERE owner=$1 AND subscription_id=$2`, owner, id); err != nil {
		return err
	}
	res, err := tx.ExecContext(ctx, `DELETE FROM agent_subscriptions WHERE owner=$1 AND id=$2`, owner, id)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return sql.ErrNoRows
	}
	return tx.Commit()
}
func (s *Store) AgentSubscriptionWorkers(ctx context.Context, owner, id string) ([]string, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT workspace_id FROM worker_agent_subscriptions WHERE owner=$1 AND subscription_id=$2 ORDER BY workspace_id`, owner, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var workspace string
		if err = rows.Scan(&workspace); err != nil {
			return nil, err
		}
		out = append(out, workspace)
	}
	return out, rows.Err()
}

func initSubscriptionDefaults(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `CREATE TABLE agent_subscription_defaults (
		owner TEXT NOT NULL, provider TEXT NOT NULL, subscription_id TEXT NOT NULL,
		PRIMARY KEY(owner,provider),
		FOREIGN KEY(owner,subscription_id) REFERENCES agent_subscriptions(owner,id) ON DELETE CASCADE
	)`)
	return err
}

func (s *Store) AgentSubscriptionDefaults(ctx context.Context, owner string) (map[string]string, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT provider,subscription_id FROM agent_subscription_defaults WHERE owner=$1`, owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var provider, id string
		if err := rows.Scan(&provider, &id); err != nil {
			return nil, err
		}
		out[provider] = id
	}
	return out, rows.Err()
}

func (s *Store) SetAgentSubscriptionDefault(ctx context.Context, owner string, v AgentSubscription, enabled bool) error {
	if !enabled {
		_, err := s.DB.ExecContext(ctx, `DELETE FROM agent_subscription_defaults WHERE owner=$1 AND provider=$2 AND subscription_id=$3`, owner, v.Provider, v.ID)
		return err
	}
	_, err := s.DB.ExecContext(ctx, `INSERT INTO agent_subscription_defaults(owner,provider,subscription_id) VALUES($1,$2,$3)
		ON CONFLICT(owner,provider) DO UPDATE SET subscription_id=excluded.subscription_id`, owner, v.Provider, v.ID)
	return err
}

func (s *Store) LoadDefaultAgentSubscription(ctx context.Context, owner, id, provider, workspace string) error {
	_, err := s.DB.ExecContext(ctx, `INSERT INTO worker_agent_subscriptions(workspace_id,provider,owner,subscription_id)
		SELECT $1,provider,owner,id FROM agent_subscriptions WHERE owner=$2 AND id=$3 AND provider=$4
		ON CONFLICT(workspace_id,provider) DO NOTHING`, workspace, owner, id, provider)
	return err
}

// SwapAgentCredential fences refresh attempts against other controllers,
// credential replacement, and deletion without holding a DB connection over HTTP.
func (s *Store) SwapAgentCredential(ctx context.Context, owner, id, expected, next string) (bool, error) {
	result, err := s.DB.ExecContext(ctx, `UPDATE agent_subscriptions SET credential=$1 WHERE owner=$2 AND id=$3 AND credential=$4`, next, owner, id, expected)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n == 1, err
}

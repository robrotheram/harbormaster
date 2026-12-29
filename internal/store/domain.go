package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"agent-workbench/internal/jsonmetadata"
	"agent-workbench/internal/projectplan"
	"agent-workbench/internal/shared"
)

var ErrOwnership = errors.New("immutable ownership mismatch")

func (s *Store) Project(ctx context.Context, id string) (shared.Project, error) {
	return jsonmetadata.Get[shared.Project](ctx, s.DB, `SELECT metadata FROM projects WHERE id=$1 AND id NOT IN (SELECT id FROM deleted_resources WHERE kind='project')`, id)
}
func (s *Store) ProjectByKey(ctx context.Context, key string) (shared.Project, error) {
	return jsonmetadata.Get[shared.Project](ctx, s.DB, `SELECT metadata FROM projects WHERE create_key=$1 AND id NOT IN (SELECT id FROM deleted_resources WHERE kind='project')`, key)
}
func (s *Store) Projects(ctx context.Context) ([]shared.Project, error) {
	return jsonmetadata.Query[shared.Project](ctx, s.DB, `SELECT metadata FROM projects WHERE id NOT IN (SELECT id FROM deleted_resources WHERE kind='project') ORDER BY id`)
}

// Count creation reservations as well as ready projects so retries cannot evade
// quota while a project namespace is still provisioning.
func (s *Store) CreatedProjectCount(ctx context.Context, userID string) (int, error) {
	prefix := userID + ":"
	var count int
	err := s.DB.QueryRowContext(ctx, `SELECT count(*) FROM projects WHERE substr(create_key,1,$1)=$2 AND id NOT IN (SELECT id FROM deleted_resources WHERE kind='project')`, len(prefix), prefix).Scan(&count)
	return count, err
}

func (s *Store) CreateProject(ctx context.Context, p shared.Project, key string) error {
	return s.createProject(ctx, p, key, nil)
}

// ImportProject commits the project and all of its planned tickets together.
func (s *Store) ImportProject(ctx context.Context, p shared.Project, key string, plan projectplan.Plan) error {
	if !plan.Valid() || p.Name != plan.Name || p.PlanDigest != plan.Digest() {
		return ErrOwnership
	}
	return s.createProject(ctx, p, key, plan.Tasks)
}

func (s *Store) createProject(ctx context.Context, p shared.Project, key string, tasks []projectplan.Task) error {
	b, err := json.Marshal(p)
	if err != nil {
		return err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `INSERT INTO projects(id,create_key,metadata) VALUES($1,$2,$3)`, p.ID, key, string(b)); err != nil {
		return err
	}
	if err = s.insertProjectTasks(ctx, tx, p, tasks); err != nil {
		return err
	}
	return tx.Commit()
}

// ensureDefaultProject provisions the project used by default API and MCP requests.
func (s *Store) ensureDefaultProject(ctx context.Context) error {
	project := shared.Project{ID: "default", Name: "Workspaces", CreatedAt: time.Now().UTC()}
	body, err := json.Marshal(project)
	if err != nil {
		return err
	}
	_, err = s.DB.ExecContext(ctx, `INSERT INTO projects(id,create_key,metadata) VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING`, project.ID, ":default-project", string(body))
	return err
}

func workspaceKey(project, key string) string { return "workspace:" + project + ":" + key }
func (s *Store) ByProjectKey(ctx context.Context, project, key string) (shared.Workspace, error) {
	w, err := s.ByKey(ctx, workspaceKey(project, key))
	if err == nil && w.ProjectID != project {
		return shared.Workspace{}, sql.ErrNoRows
	}
	return w, err
}

func (s *Store) CreateLimited(ctx context.Context, w shared.Workspace, key string, limits shared.WorkspaceLimits) error {
	if !shared.ValidID(w.ProjectID) || !shared.ValidID(w.HomeID) || !shared.ValidAgentKind(w.AgentKind) {
		return ErrOwnership
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = lockAdmission(ctx, tx); err != nil {
		return err
	}
	if w.QuotaUserID == "" {
		w.QuotaUserID = shared.WorkspaceQuotaUser(ctx)
	}
	if err = checkAdmission(ctx, tx, w, limits, true); err != nil {
		return err
	}
	var exists string
	if err = tx.QueryRowContext(ctx, `SELECT id FROM projects WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM deleted_resources WHERE kind='project' AND deleted_resources.id=projects.id)`, w.ProjectID).Scan(&exists); err != nil {
		return err
	}
	b, err := json.Marshal(workspaceRecord{Owner: w.AgentOwner, Workspace: w, QuotaUser: w.QuotaUserID})
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO workspaces(id,create_key,metadata) VALUES($1,$2,$3)`, w.ID, workspaceKey(w.ProjectID, key), string(b)); err != nil {
		return err
	}
	reserved := 0
	if w.State != "STOPPED" {
		reserved = 1
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO workspace_admission(workspace_id,project_id,owner_id,reserved,cpu,memory_bytes) VALUES($1,$2,$3,$4,$5,$6)", w.ID, w.ProjectID, w.QuotaUserID, reserved, w.CPULimit, w.MemoryLimitBytes); err != nil {
		return err
	}
	return tx.Commit()
}
func (s *Store) saveWorkspace(ctx context.Context, w shared.Workspace) error {
	if !shared.ValidID(w.HomeID) {
		return ErrOwnership
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = lockAdmission(ctx, tx); err != nil {
		return err
	}
	var owner, operation string
	var priorReservation int
	if err = tx.QueryRowContext(ctx, "SELECT owner_id,operation_id,reserved FROM workspace_admission WHERE workspace_id=$1", w.ID).Scan(&owner, &operation, &priorReservation); err != nil {
		return err
	}
	if operation != w.QuotaOperation {
		return shared.CodedError{Status: 409, Code: "STALE_WORKSPACE_OPERATION"}
	}
	w.QuotaUserID = owner
	reserved := 1
	if w.State == "STOPPED" {
		if priorReservation == 2 {
			return shared.CodedError{Status: 409, Code: "WORKSPACE_START_PENDING"}
		}
		reserved = 0
	}
	if _, err = tx.ExecContext(ctx, "UPDATE workspace_admission SET reserved=$2,cpu=$3,memory_bytes=$4 WHERE workspace_id=$1", w.ID, reserved, w.CPULimit, w.MemoryLimitBytes); err != nil {
		return err
	}
	if err = writeWorkspace(ctx, tx, w); err != nil {
		return err
	}
	return tx.Commit()
}
func writeWorkspace(ctx context.Context, tx *sql.Tx, w shared.Workspace) error {
	old, err := jsonmetadata.Get[workspaceRecord](ctx, tx, `SELECT metadata FROM workspaces WHERE id=$1`, w.ID)
	if err != nil {
		return err
	}
	if old.Owner != w.AgentOwner || old.ProjectAgent != w.ProjectAgent || old.ProjectID != w.ProjectID || old.HomeID != w.HomeID || old.AgentKind != w.AgentKind || old.ParentID != w.ParentID || old.TemplateID != w.TemplateID || old.Branch != w.Branch {
		return ErrOwnership
	}
	data, err := json.Marshal(workspaceRecord{Owner: w.AgentOwner, Workspace: w, QuotaUser: w.QuotaUserID, Operation: w.QuotaOperation})
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE workspaces SET metadata=$1 WHERE id=$2`, string(data), w.ID); err != nil {
		return err
	}
	return nil
}

// SaveProjectNamespace only updates a live project's deployment projection.
func (s *Store) SaveProjectNamespace(ctx context.Context, p shared.Project) error {
	if p.DeploymentNamespace == "" || p.DeploymentNamespace != shared.ProjectNamespace(p.ID) {
		return ErrOwnership
	}
	b, err := json.Marshal(p)
	if err != nil {
		return err
	}
	result, err := s.DB.ExecContext(ctx, `UPDATE projects SET metadata=$1 WHERE id=$2 AND id NOT IN (SELECT id FROM deleted_resources WHERE kind='project')`, string(b), p.ID)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n != 1 {
		return sql.ErrNoRows
	}
	return err
}

// RenameProject changes only the display name. Callers serialize project mutations.
func (s *Store) RenameProject(ctx context.Context, id, name string) (shared.Project, error) {
	p, err := s.Project(ctx, id)
	if err != nil {
		return p, err
	}
	p.Name = name
	return p, s.SaveProjectMetadata(ctx, p)
}

// SaveProjectMetadata updates settings under the project mutation lock.
func (s *Store) SaveProjectMetadata(ctx context.Context, p shared.Project) error {
	body, err := json.Marshal(p)
	if err != nil {
		return err
	}
	result, err := s.DB.ExecContext(ctx, `UPDATE projects SET metadata=$1 WHERE id=$2 AND id NOT IN (SELECT id FROM deleted_resources WHERE kind='project')`, string(body), p.ID)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err == nil && n != 1 {
		err = sql.ErrNoRows
	}
	return err
}

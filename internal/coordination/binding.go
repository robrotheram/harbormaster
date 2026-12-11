package coordination

import "context"

func (s *Service) Binding(ctx context.Context, project string) (workspace string, notes bool, err error) {
	var enabled int
	err = s.DB.QueryRowContext(ctx, `SELECT workspace_id,notes_enabled FROM project_coordination WHERE project_id=$1`, project).Scan(&workspace, &enabled)
	if err != nil {
		return "", false, ErrDenied
	}
	return workspace, enabled == 1, nil
}
func (s *Service) Bind(ctx context.Context, project, workspace string, notes bool) (bool, error) {
	enabled := 0
	if notes {
		enabled = 1
	}
	result, err := s.DB.ExecContext(ctx, `INSERT INTO project_coordination(project_id,workspace_id,notes_enabled) VALUES($1,$2,$3) ON CONFLICT(project_id) DO UPDATE SET notes_enabled=$3 WHERE project_coordination.workspace_id=$2`, project, workspace, enabled)
	if err != nil {
		return false, err
	}
	rows, err := result.RowsAffected()
	return rows == 1, err
}

package store

import (
	"context"
	"database/sql"

	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/projectplan"
	"agent-workbench/internal/shared"
)

// Allocate all IDs first so a dependency can also point to a later ticket.
func (s *Store) insertProjectTasks(ctx context.Context, tx *sql.Tx, project shared.Project, tasks []projectplan.Task) error {
	ids := make([]string, len(tasks))
	for i := range ids {
		ids[i] = shared.NewID("work_")
	}
	for i, task := range tasks {
		id := ids[i]
		work := shared.WorkItem{ID: id, ProjectID: project.ID, Kind: task.Kind, State: "planned", CreatedAt: project.CreatedAt, UpdatedAt: project.CreatedAt}
		if err := orchestration.InsertPlannedWork(ctx, tx, work, "plan/"+id); err != nil {
			return err
		}
		board := BoardItem{ID: id, ProjectID: project.ID, Stage: "planned", ExecutionState: "planned", Title: task.Title, Description: &task.Description, Priority: task.Priority, DependencyModes: map[string]string{}}
		for _, dep := range task.Dependencies {
			target := ids[dep.Task-1]
			board.Dependencies = append(board.Dependencies, target)
			board.DependencyModes[target] = dep.Mode
		}
		if err := s.saveBoardItem(ctx, tx, board, 0); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO work_references(project_id,work_id,number) VALUES($1,$2,$3)", project.ID, id, i+1); err != nil {
			return err
		}
	}
	return nil
}

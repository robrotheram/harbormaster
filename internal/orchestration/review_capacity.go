package orchestration

import (
	"context"
	"encoding/json"
	"sort"
	"time"

	"agent-workbench/internal/shared"
)

type ReviewWorker struct {
	WorkspaceID string
	Reviews     []shared.WorkItem
	latest      time.Time
}

// ReviewWorkers groups every pending review on an agent, independently of UI
// pagination. A single unsupported review protects the whole worker.
func (r Repository) ReviewWorkers(ctx context.Context, project string) ([]ReviewWorker, error) {
	rows, err := r.DB.QueryContext(ctx, "SELECT metadata FROM work_items WHERE project_id=$1 ORDER BY id", project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	groups := map[string]*ReviewWorker{}
	keep := map[string]bool{}
	for rows.Next() {
		var data string
		if err := rows.Scan(&data); err != nil {
			return nil, err
		}
		var item shared.WorkItem
		if err := json.Unmarshal([]byte(data), &item); err != nil {
			return nil, err
		}
		if item.State != "awaiting_review" && item.State != "changes_requested" {
			continue
		}
		if !item.AutomaticWorker || item.Kind != "software" || item.FileSpace != "worktree" || item.LatestAttemptID == "" {
			keep[item.WorkspaceID] = true
			continue
		}
		group := groups[item.WorkspaceID]
		if group == nil {
			group = &ReviewWorker{WorkspaceID: item.WorkspaceID}
			groups[item.WorkspaceID] = group
		}
		group.Reviews = append(group.Reviews, item)
		if item.UpdatedAt.After(group.latest) {
			group.latest = item.UpdatedAt
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]ReviewWorker, 0, len(groups))
	for id, group := range groups {
		if !keep[id] {
			out = append(out, *group)
		}
	}
	// Prefer the worker whose most recent review has waited the longest.
	sort.Slice(out, func(i, j int) bool {
		if out[i].latest.Equal(out[j].latest) {
			return out[i].WorkspaceID < out[j].WorkspaceID
		}
		return out[i].latest.Before(out[j].latest)
	})
	return out, nil
}

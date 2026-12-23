package forge

import (
	"context"
	"fmt"
	"net/http"
)

// GitHub publishes check runs and commit statuses independently. Bound each
// lookup to one page and retain any useful evidence if the other is incomplete.
func (c Client) githubChecks(ctx context.Context, repository string, r *Review) bool {
	path := c.repositoryPath(repository) + "/commits/" + r.Source.Commit
	base := c.repositoryURL(repository)
	var runs struct {
		Count int `json:"total_count"`
		Items []struct {
			ID         int64  `json:"id"`
			Name       string `json:"name"`
			SHA        string `json:"head_sha"`
			Status     string `json:"status"`
			Conclusion string `json:"conclusion"`
		} `json:"check_runs"`
	}
	err := c.call(ctx, http.MethodGet, path+"/check-runs?per_page=100", nil, &runs)
	complete := err == nil && runs.Items != nil && runs.Count == len(runs.Items)
	if err == nil {
		for _, run := range runs.Items {
			if !objectID.MatchString(run.SHA) || run.Name == "" {
				complete = false
				continue
			}
			state := checkState(run.Status)
			if run.Status == "completed" {
				state = checkState(run.Conclusion)
			} else if state == "passed" {
				state = "unavailable"
			}
			check := Check{Name: run.Name, Commit: run.SHA, State: state}
			if run.ID > 0 {
				check.URL = fmt.Sprintf("%s/runs/%d", base, run.ID)
			}
			r.Checks = append(r.Checks, check)
		}
	}
	var statuses struct {
		Count int    `json:"total_count"`
		SHA   string `json:"sha"`
		State string `json:"state"`
		Items []struct {
			Name  string `json:"context"`
			State string `json:"state"`
		} `json:"statuses"`
	}
	if err := c.call(ctx, http.MethodGet, path+"/status?per_page=100", nil, &statuses); err != nil || !objectID.MatchString(statuses.SHA) {
		return false
	}
	// GitHub reports pending even when no legacy status contexts exist.
	// A conflicting aggregate must never turn a partial result green.
	matches := statuses.State == "" || statuses.State == "success" || (statuses.State == "pending" && len(statuses.Items) == 0)
	for _, status := range statuses.Items {
		if status.Name == "" {
			complete = false
			continue
		}
		state := checkState(status.State)
		if state == checkState(statuses.State) {
			matches = true
		}
		r.Checks = append(r.Checks, Check{Name: status.Name, Commit: statuses.SHA, State: state, URL: r.URL + "/checks"})
	}
	return complete && matches && statuses.SHA == r.Source.Commit && statuses.Items != nil && statuses.Count == len(statuses.Items)
}

func checkState(value string) string {
	switch value {
	case "success":
		return "passed"
	case "failure", "failed", "error", "timed_out", "cancelled", "canceled", "action_required", "startup_failure":
		return "failed"
	case "pending", "queued", "in_progress", "waiting", "requested", "created", "running", "manual", "preparing", "scheduled", "waiting_for_resource":
		return "pending"
	case "skipped", "neutral":
		return "skipped"
	default:
		return "unavailable"
	}
}

// Preserve the tested SHA even for a merged-results pipeline or a stale run.
// Neither establishes that the current source commit passed.
func sourceCI(source string, checks []Check, complete bool) string {
	result := "unavailable"
	for _, check := range checks {
		if check.Commit != source {
			complete = false
			continue
		}
		switch check.State {
		case "failed":
			return "failed"
		case "pending":
			result = "pending"
		case "passed":
			if result != "pending" {
				result = "passed"
			}
		default:
			complete = false
		}
	}
	if !complete {
		return "unavailable"
	}
	return result
}

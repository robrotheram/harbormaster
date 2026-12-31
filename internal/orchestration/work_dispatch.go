package orchestration

import (
	"agent-workbench/internal/shared"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
)

const pendingAttempts = `SELECT project_id, work_item_id, id, workspace_id FROM work_attempts WHERE active_workspace IS NOT NULL`

// TickAttempt reconciles a single durable receipt without scanning or waiting
// for unrelated workers. Periodic recovery and targeted wakeups share locks
// and reload state after acquiring them, so a stale wakeup is harmless.
func (r Repository) TickAttempt(ctx context.Context, s *Scheduler, project, workID, attemptID string) error {
	return r.tickAttempts(ctx, s, pendingAttempts+` AND project_id=$1 AND work_item_id=$2 AND id=$3`, project, workID, attemptID)
}

// TickWork participates in the existing scheduler and lifecycle locks. A lost
// acknowledgement always retries the same native acceptance key.
func (r Repository) TickWork(ctx context.Context, s *Scheduler) error {
	return r.tickAttempts(ctx, s, pendingAttempts+` ORDER BY id`)
}

func (r Repository) tickAttempts(ctx context.Context, s *Scheduler, query string, args ...any) error {
	rows, err := r.DB.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	type pending struct {
		project, work, attempt, workspace string
	}
	var list []pending
	for rows.Next() {
		var p pending
		if err = rows.Scan(&p.project, &p.work, &p.attempt, &p.workspace); err != nil {
			rows.Close()
			return err
		}
		list = append(list, p)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	var failures error
	for _, p := range list {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		func() {
			unlock := s.Lock("work:"+p.work, p.workspace)
			defer unlock()
			// Reload after obtaining the same lock used by API transitions.
			a, e := r.Attempt(ctx, p.project, p.work, p.attempt)
			if errors.Is(e, sql.ErrNoRows) {
				return
			}
			if e != nil {
				failures = errors.Join(failures, e)
				return
			}
			if a.ID != p.attempt || a.WorkItemID != p.work || a.WorkspaceID != p.workspace {
				failures = errors.Join(failures, errors.New("inconsistent work attempt identity"))
				return
			}
			if attemptFinished(a) {
				return
			}
			previousTask := a.TaskID
			save := func() {
				a.UpdatedAt = s.Now().UTC()
				if err := r.saveAttempt(ctx, p.project, a); err != nil {
					failures = errors.Join(failures, err)
				} else if s.AttemptChanged != nil && (a.TaskID != previousTask || attemptFinished(a)) {
					s.AttemptChanged(a.ID)
				}
			}
			available, e := s.projectAvailable(ctx, p.project)
			if e != nil {
				failures = errors.Join(failures, e)
				return
			}
			if !available {
				a.State, a.ErrorCode = "failed", "NOT_FOUND_OR_FORBIDDEN"
				save()
				return
			}
			ws, e := s.Workspaces.Workspace(ctx, a.WorkspaceID)
			if e != nil {
				if errors.Is(e, sql.ErrNoRows) {
					a.State = "failed"
					a.ErrorCode = "NOT_FOUND_OR_FORBIDDEN"
					save()
				} else {
					failures = errors.Join(failures, e)
				}
				return
			}
			if !s.canUseWorkspace(ws, p.project) {
				a.State = "failed"
				a.ErrorCode = "NOT_FOUND_OR_FORBIDDEN"
				save()
				return
			}
			item, e := r.Work(ctx, p.project, a.WorkItemID)
			if e != nil {
				return
			}
			workerCtx := shared.WithWorkspaceQuotaUser(ctx, item.ControllerID)
			if a.TaskID != "" {
				// A stopped guest must be woken to observe its durable receipt.
				// Read-like observation avoids renewing an explicit user-open.
				if observer, ok := s.Lifecycle.(interface {
					ObserveTask(context.Context, *shared.Workspace) error
				}); ok {
					if e = observer.ObserveTask(workerCtx, &ws); e != nil {
						return
					}
				}
				cancelling := a.State == "cancel_requested"
				if cancelling {
					body, _ := json.Marshal(map[string]string{"idempotency_key": "work:" + a.ID + ":cancel"})
					// Even if cancellation is rejected or its acknowledgement is lost,
					// observe the task. Retry with the same key while it remains active.
					_, _, _ = s.Agent.Agent(ctx, ws.ID, "POST", "/v1/tasks/"+a.TaskID+"/cancel", body)
				}
				status, b, e := s.Agent.Agent(ctx, ws.ID, "GET", "/v1/tasks/"+a.TaskID, nil)
				var task shared.Task
				if e != nil || status != 200 || json.Unmarshal(b, &task) != nil || !shared.ValidTask(task, ws.ID) || task.ID != a.TaskID {
					return
				}
				a.State = task.State
				a.ErrorCode = shared.SanitizedTaskError(task.ErrorCode)
				if cancelling && shared.Active(task.State) {
					a.State = "cancel_requested"
				}
				if task.State == "completed" || task.State == "succeeded" {
					if cancelling {
						a.State = "cancelled"
					} else {
						a.State = "awaiting_review"
						a.Artifacts = []shared.WorkArtifact{}
						for index, path := range item.ArtifactPaths {
							body, _ := json.Marshal(map[string]string{"source_path": path, "idempotency_key": fmt.Sprintf("work:%s:artifact:%d", a.ID, index)})
							status, bytes, err := s.Agent.Agent(ctx, ws.ID, "POST", item.CheckoutEndpoint("/v1/artifacts"), body)
							var artifact shared.WorkArtifact
							if err != nil || (status != 200 && status != 201) || json.Unmarshal(bytes, &artifact) != nil || !shared.ValidID(artifact.ID) {
								a.State = "failed"
								a.ErrorCode = "ARTIFACT_PUBLICATION_FAILED"
								break
							}
							artifact.ContentURL = "/v1/work-items/" + item.ID + "/artifacts/" + artifact.ID + "/content?project_id=" + url.QueryEscape(p.project)
							a.Artifacts = append(a.Artifacts, artifact)
						}

					}
				}
				if ws.PersonalAgent() && !shared.Active(task.State) {
					if s.ArchiveAttempt == nil {
						failures = errors.Join(failures, errors.New("work archive unavailable"))
						return
					}
					if err := s.ArchiveAttempt(ctx, p.project, a); err != nil {
						failures = errors.Join(failures, err)
						return
					}
					a.ProjectSaved = true
				}
				save()
				return
			}
			if a.State == "cancel_requested" { // Resolve uncertain dispatch before cancelling; never abandon a possibly accepted task.
				if !a.DispatchStarted {
					a.State = "cancelled"
					save()
					return
				}
			}
			ready, e := s.Lifecycle.StartForDispatch(workerCtx, &ws, a.DispatchStarted)
			if e != nil {
				a.ErrorCode = "WORKSPACE_UNAVAILABLE"
				save()
				return
			}
			if !ready {
				return
			}
			cancelling := a.State == "cancel_requested"
			projectMounted := !s.SharedWorkspace && ws.ProjectWorktrees && ws.ProjectID == p.project
			if ws.PersonalAgent() && !a.DispatchStarted {
				// Never silently place personal agent output on the worker disk.
				a.FileSpace = "worktree"
			}
			if a.FileSpace == "auto" {
				a.FileSpace = "worker"
				if !a.DispatchStarted && projectMounted {
					a.FileSpace = "worktree"
				}
			}
			if a.FileSpace == "worktree" && !projectMounted && !a.DispatchStarted {
				a.State, a.ErrorCode = "failed", "WORKTREE_UNAVAILABLE"
				save()
				return
			}
			a.DispatchStarted = true
			if !cancelling {
				a.State = "dispatching"
			}
			a.UpdatedAt = s.Now().UTC()
			if e = r.saveAttempt(ctx, p.project, a); e != nil {
				failures = errors.Join(failures, e)
				return
			}
			path, digest := a.SpecificationPath, a.SpecificationDigest
			if path == "" { // Existing attempts use their parent's original reference.
				path, digest = item.SpecificationPath, item.SpecificationDigest
			}
			provider, model, effort := item.Provider, item.Model, item.ReasoningEffort
			if a.SelectionRecorded {
				provider, model, effort = a.Provider, a.Model, a.ReasoningEffort
			}
			payload := map[string]any{"instruction_path": path, "specification_digest": digest, "provider": provider, "idempotency_key": "work:" + a.ID}
			if a.ResumeTaskID != "" {
				payload["resume_task_id"] = a.ResumeTaskID
			}
			if a.FileSpace == "worktree" {
				payload["work_item_id"] = item.ID
				if len(a.CheckoutTargets) > 0 {
					payload["checkout_targets"] = a.CheckoutTargets
				}
			}
			if profile := item.WorkspaceProfile(); profile == shared.WorkKindDataScience || profile == shared.WorkKindDesktop {
				payload["work_kind"] = profile
			}
			// Older workers reject unknown fields. Omit an unset model so the
			// existing worker-default execution contract remains compatible.
			if model != "" {
				payload["model"] = model
			}
			if effort != "" {
				payload["reasoning_effort"] = effort
			}
			b, _ := json.Marshal(payload)
			status, reply, e := s.Agent.Agent(ctx, ws.ID, "POST", "/v1/tasks/from-file", b)
			if e != nil {
				return
			}
			var task shared.Task
			if (status == 200 || status == 202) && json.Unmarshal(reply, &task) == nil && shared.ValidTask(task, ws.ID) {
				a.TaskID = task.ID
				a.State = task.State
				// A replay may return a terminal receipt. Observe it through the
				// normal completion path before releasing the worker.
				if !shared.Active(task.State) {
					a.State = "running"
				}
				if cancelling {
					a.State = "cancel_requested"
				}
				a.ErrorCode = ""
				if e = s.Workspaces.SaveTask(ctx, task); e != nil {
					failures = errors.Join(failures, e)
				}
			} else if (status == 409 && acceptanceCode(reply) == "WORKSPACE_BUSY") || status == 429 {
				// Reconcile the original acceptance key without dropping the
				// user's cancellation intent when the guest asks us to retry.
				if !cancelling {
					a.State = "blocked"
				}
				a.ErrorCode = "WORKSPACE_BUSY"
				if status == 429 {
					a.ErrorCode = "QUEUE_FULL"
				}
			} else if status >= 400 && status < 500 {
				a.State = "failed"
				a.ErrorCode = "SPECIFICATION_ACCEPTANCE_FAILED"
				if acceptanceCode(reply) == "WORKTREE_UNAVAILABLE" {
					a.ErrorCode = "WORKTREE_UNAVAILABLE"
				}
			}
			save()
		}()
	}
	return failures
}

func acceptanceCode(body []byte) string {
	var response struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(body, &response)
	return response.Code
}

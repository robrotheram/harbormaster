package api

import (
	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/projectfiles"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
)

func (s *Server) registerWorkExecution(mux *shared.ManagementMux, repo orchestration.Repository) {
	s.registerWorkImages(mux, repo)
	s.registerWorkFiles(mux)
	s.registerWorkReports(mux)
	shared.GetWorkItemAttemptResult.Register(mux, handleRequest(s.getWorkItemAttemptResult))
	shared.PostWorkItemRun.Register(mux, s.postWorkItemRun)
	shared.GetWorkItemAttempts.Register(mux, handleRequest(s.getWorkItemAttempts))
	shared.GetWorkItemAttemptChanges.Register(mux, handleRequest(s.getWorkItemAttemptChanges))
	shared.PostWorkItemReview.Register(mux, handleRequest(s.postWorkItemReview))
	shared.GetWorkItemArtifactContent.Register(mux, handleRequest(s.getWorkItemArtifactContent))
}

type workRunInput struct {
	ProjectID string             `json:"project_id"`
	Key       string             `json:"idempotency_key"`
	Selection *shared.AgentModel `json:"selection,omitempty"`
}

func (s *Server) runWork(w http.ResponseWriter, r *http.Request, repo orchestration.Repository, id string, in workRunInput) {
	unlock := s.operations.Lock("work:" + id)
	defer unlock()
	item, err := repo.Work(r.Context(), in.ProjectID, id)
	if err != nil {
		workFailure.write(w, err)
		return
	}
	if !s.checkWorkController(w, r, item) {
		return
	}
	if !shared.ValidKey(in.Key) || !validExplicitSelection(in.Selection) {
		workFailure.write(w, orchestration.ErrInvalidWork)
		return
	}

	if existing, err := repo.AttemptByDeliveryKey(r.Context(), in.ProjectID, id, in.Key); err == nil {
		if in.Selection != nil && (existing.Provider != in.Selection.Provider || existing.Model != in.Selection.Model || existing.ReasoningEffort != in.Selection.ReasoningEffort) {
			workFailure.write(w, orchestration.ErrConflict)
			return
		}
		shared.JSON(w, 202, attemptForReader(principalFrom(r), item, existing))
		return
	} else if !errors.Is(err, store.ErrNotFound) {
		workFailure.write(w, err)
		return
	}
	if !ownsSpecification(principalFrom(r), item) {
		shared.Error(w, 403, "PRIVATE_INSTRUCTIONS_REQUIRED")
		return
	}
	if item.SpecificationPath == "" {
		workFailure.write(w, orchestration.ErrConflict)
		return
	}
	card, err := s.Store.BoardItem(r.Context(), in.ProjectID, item.ID)
	if err != nil {
		workFailure.write(w, err)
		return
	}
	if !s.checkWorkDependencies(w, r, repo, card) {
		return
	}
	provider := item.Provider
	if in.Selection != nil {
		provider = in.Selection.Provider
	}
	automatic, err := s.usesProjectAgent(r, item)
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	if automatic {
		item.WorkspaceID, err = s.personalWorkTarget(r, item)
		if err != nil {
			requestFailure.write(w, err)
			return
		}
	}
	release := s.operations.Lock(item.WorkspaceID)
	defer release()
	ws, err := s.Store.Workspace(r.Context(), item.WorkspaceID)
	if err != nil || !s.workspaceInProject(ws, in.ProjectID) || !privateChatTarget(principalFrom(r), ws) {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return
	}
	if in.Selection != nil || s.cfg.SubscriptionGatewayToken != "" || principalFrom(r).subscriptionOwner() != "" {
		if err = s.checkProjectAgentAvailable(r.Context(), ws); err != nil {
			requestFailure.write(w, err)
			return
		}
		err = s.prepareTaskSubscription(r, ws, provider)
	} else {
		err = s.prepareWorkSubscription(r, item.WorkspaceID, provider)
	}
	if err != nil {
		workFailure.write(w, err)
		return
	}
	if ws.PersonalAgent() {
		if err := s.ensureWorkInput(r.Context(), &ws, item); err != nil {
			requestFailure.write(w, err)
			return
		}
	}
	if in.Selection != nil {
		if !ws.PersonalAgent() {
			if err := s.Service.Start(r.Context(), &ws); err != nil {
				runtimeFailure.write(w, err)
				return
			}
		}
		if err := s.checkAgentSelection(r.Context(), ws.ID, in.Selection); err != nil {
			runtimeFailure.write(w, err)
			return
		}
	}
	a, err := repo.RunWorkWithSelection(r.Context(), in.ProjectID, id, in.Key, item.WorkspaceID, in.Selection, s.now())
	if err != nil {
		workFailure.write(w, err)
		return
	}
	s.notifyWorkReady()
	shared.JSON(w, 202, attemptForReader(principalFrom(r), item, a))
}

func (s *Server) postWorkItemRun(w http.ResponseWriter, r *http.Request) {
	repo := s.workRepository()

	var in workRunInput
	if !decodeRouteBody(w, r, &in) || !s.AuthorizeProject(w, r, in.ProjectID) {
		return
	}
	s.runWork(w, r, repo, r.PathValue("id"), in)
}

func (s *Server) getWorkItemAttempts(w http.ResponseWriter, r *http.Request) error {
	repo := s.workRepository()

	project, ok := s.ProjectForRequest(w, r, r.URL.Query().Get("project_id"))
	if !ok {
		return nil
	}
	if project == "" {
		shared.Error(w, 400, "PROJECT_REQUIRED")
		return nil
	}
	items, err := repo.Attempts(r.Context(), project, r.PathValue("id"))
	if err != nil {
		return workFailure.wrap(err)
	}
	item, err := repo.Work(r.Context(), project, r.PathValue("id"))
	if err != nil {
		return workFailure.wrap(err)
	}
	attemptsForReader(principalFrom(r), item, items)
	shared.JSON(w, 200, map[string]any{"items": items})
	return nil
}

func (s *Server) getWorkItemAttemptChanges(w http.ResponseWriter, r *http.Request) error {
	repo := s.workRepository()

	project, ok := s.ProjectForRequest(w, r, r.URL.Query().Get("project_id"))
	if !ok {
		return nil
	}
	if project == "" {
		shared.Error(w, 400, "PROJECT_REQUIRED")
		return nil
	}
	ctx := r.Context()
	attempt, err := repo.Attempt(ctx, project, r.PathValue("id"), r.PathValue("attempt"))
	if err != nil {
		return workFailure.wrap(err)
	}
	if attempt.FileSpace != "worktree" && !s.canReadWorkChat(r, project, attempt) {
		return notFound
	}
	var changes *shared.TaskChanges
	if attempt.TaskID == "" || shared.Active(attempt.State) {
		shared.JSON(w, 200, changes)
		return nil
	}
	if attempt.ProjectSaved {
		data, err := projectfiles.ReadArchive(ctx, s.cfg.ProjectFiles, attemptKey(project, attempt)+"changes")
		if err != nil || json.Unmarshal(data, &changes) != nil {
			return storageUnavailable
		}
		shared.JSON(w, 200, changes)
		return nil
	}
	ws, err := s.Store.Workspace(ctx, attempt.WorkspaceID)
	if err != nil || !s.workspaceInProject(ws, project) {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil
	}
	unlock := s.operations.Lock(ws.ID)
	defer unlock()
	if err := s.Service.ObserveTask(ctx, &ws); err != nil {
		shared.Error(w, 503, "WORKSPACE_UNAVAILABLE")
		return nil
	}
	status, data, err := s.Runtime.Agent(ctx, ws.ID, "GET", "/v1/tasks/"+attempt.TaskID+"/changes", nil)
	if err != nil {
		shared.Error(w, 503, "WORKSPACE_UNAVAILABLE")
		return nil
	}
	if status != 404 && (status != 200 || json.Unmarshal(data, &changes) != nil || changes == nil || changes.Files == nil) {
		shared.Error(w, 503, "TASK_CHANGES_UNAVAILABLE")
		return nil
	}
	shared.JSON(w, 200, changes)
	return nil
}

func (s *Server) postWorkItemReview(w http.ResponseWriter, r *http.Request) error {
	repo := s.workRepository()

	var in struct {
		ProjectID         string `json:"project_id"`
		Accepted          *bool  `json:"accepted"`
		Decision          string `json:"decision,omitempty"`
		Feedback          string `json:"feedback,omitempty"`
		ExpectedAttemptID string `json:"expected_attempt_id"`
		ExpectedVersion   string `json:"expected_version,omitempty"`
	}
	if !decodeRouteBody(w, r, &in) || !s.AuthorizeProject(w, r, in.ProjectID) {
		return nil
	}
	if (in.Decision != "" && in.Decision != "closed") || (in.Decision == "closed" && in.Accepted != nil) || (in.Decision == "" && in.Accepted == nil) {
		return invalidRequest
	}
	unlock := s.operations.Lock("work:"+r.PathValue("id"), "feature:"+in.ProjectID)
	defer unlock()
	current, err := repo.Work(r.Context(), in.ProjectID, r.PathValue("id"))
	if err != nil {
		return workFailure.wrap(err)
	}
	if current.State != "awaiting_review" && in.ExpectedAttemptID == "" {
		shared.Error(w, 409, "WORK_STATE_CONFLICT")
		return nil
	}
	if (current.State == "awaiting_review" || in.ExpectedAttemptID != "") && (in.ExpectedAttemptID == "" || current.LatestAttemptID != in.ExpectedAttemptID) {
		shared.Error(w, 409, "WORK_STATE_CONFLICT")
		return nil
	}
	actor := principalFrom(r)
	if current.ReviewerID != "" && !actor.admin && actor.human.ID != current.ReviewerID {
		shared.Error(w, 403, "ASSIGNED_REVIEWER_REQUIRED")
		return nil
	}
	decision := "changes_requested"
	if in.Decision == "closed" {
		decision = "closed"
	} else if *in.Accepted {
		if current.FileSpace == "worktree" {
			shared.Error(w, 409, "WORKTREE_APPROVAL_REQUIRED")
			return nil
		}
		decision = "accepted"
	}
	feedback := strings.TrimSpace(in.Feedback)
	if decision == "changes_requested" && (feedback == "" || len(feedback) > 4000) {
		shared.Error(w, 400, "REVIEW_FEEDBACK_REQUIRED")
		return nil
	}
	if in.ExpectedVersion != "" {
		if decision != "changes_requested" {
			return invalidRequest
		}
		if _, err := s.currentReview(r.Context(), current, in.ExpectedVersion); err != nil {
			return err
		}
	}
	if decision != "changes_requested" {
		feedback = ""
	}
	item, err := repo.ReviewRevisionBy(r.Context(), in.ProjectID, r.PathValue("id"), decision, in.ExpectedAttemptID, actor.human.ID, feedback, s.now())
	if err != nil {
		return workFailure.wrap(err)
	}
	if decision == "changes_requested" && item.FileSpace == "worktree" {
		by := actor.human.ID
		if by == "" {
			by = "operator"
		}
		if err := s.reopenCandidate(r.Context(), item, by, "task_feedback", item.ID); err != nil {
			return storageFailure.wrap(err)
		}
	}
	shared.JSON(w, 200, workForReader(actor, item))
	return nil
}

func (s *Server) getWorkItemArtifactContent(w http.ResponseWriter, r *http.Request) error {
	repo := s.workRepository()

	project, ok := s.ProjectForRequest(w, r, r.URL.Query().Get("project_id"))
	if !ok {
		return nil
	}
	if project == "" {
		shared.Error(w, 400, "PROJECT_REQUIRED")
		return nil
	}
	attempts, err := repo.Attempts(r.Context(), project, r.PathValue("id"))
	if err != nil {
		return workFailure.wrap(err)
	}
	for _, a := range attempts {
		for _, artifact := range a.Artifacts {
			if artifact.ID != r.PathValue("artifact") || !shared.ValidID(artifact.ID) {
				continue
			}
			var b []byte
			if a.ProjectSaved {
				b, err = projectfiles.ReadArchive(r.Context(), s.cfg.ProjectFiles, attemptKey(project, a)+artifact.ID)
				if err != nil {
					return storageUnavailable
				}
			} else {
				ws, err := s.Store.Workspace(r.Context(), a.WorkspaceID)
				if err != nil || !s.workspaceInProject(ws, project) {
					shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
					return nil
				}
				unlock := s.operations.Lock(ws.ID)
				defer unlock()
				if err := s.Service.ObserveTask(r.Context(), &ws); err != nil {
					shared.Error(w, 503, "WORKSPACE_UNAVAILABLE")
					return nil
				}
				var status int
				status, b, err = s.Runtime.Agent(r.Context(), ws.ID, "GET", "/v1/artifacts/"+artifact.ID+"/content", nil)
				if err != nil {
					shared.Error(w, 503, "WORKSPACE_UNAVAILABLE")
					return nil
				}
				if status != 200 {
					shared.Error(w, 503, "ARTIFACT_UNAVAILABLE")
					return nil
				}
			}
			digest := sha256.Sum256(b)
			if artifact.SHA256 != hex.EncodeToString(digest[:]) {
				shared.Error(w, http.StatusBadGateway, "ARTIFACT_DIGEST_MISMATCH")
				return nil
			}
			w.Header().Set("Content-Type", "application/octet-stream")
			w.Header().Set("Content-Disposition", "attachment")
			w.Header().Set("Cache-Control", "private, no-store")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			w.Write(b)
			return nil
		}
	}
	shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
	return nil
}

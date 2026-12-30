package api

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func (s *Server) registerWorkFiles(mux *shared.ManagementMux) {
	for _, routes := range []struct{ work, project shared.ManagementRoute }{{shared.GetWorkItemFiles, shared.GetProjectCheckoutFiles}, {shared.PostWorkItemFiles, shared.PostProjectCheckoutFiles}} {
		routes.work.Register(mux, handleRequest(s.browseWorkFiles))
		routes.project.Register(mux, s.browseProjectWorkFiles)
	}
	shared.PostReviewSecurity.Register(mux, handleRequest(s.reviewSecurity))
	shared.PostReviewPriorities.Register(mux, handleRequest(s.setReviewPriorities))
	shared.PostProjectCheckoutRepository.Register(mux, handleRequest(s.postProjectCheckoutRepository))
}

func (s *Server) browseCheckout(w http.ResponseWriter, r *http.Request, ws shared.Workspace, endpoint string) {
	ctx := r.Context()
	method := r.Method
	var input struct {
		Path string `json:"path"`
	}
	var body []byte
	if method == http.MethodPost {
		if !decodeRouteBody(w, r, &input) {
			return
		}
		if !shared.ValidProjectFile(input.Path) {
			shared.Error(w, 400, "INVALID_PROJECT_FILE")
			return
		}
		endpoint += "/inspect"
		body, _ = json.Marshal(input)
	}

	unlock := s.operations.Lock(ws.ID)
	defer unlock()
	if err := s.Service.ObserveTask(ctx, &ws); err != nil {
		shared.Error(w, 503, "WORKSPACE_UNAVAILABLE")
		return
	}
	status, data, err := s.Runtime.Agent(ctx, ws.ID, method, endpoint, body)
	if method == http.MethodGet {
		var files shared.WorkspaceFiles
		if err != nil || status != 200 || json.Unmarshal(data, &files) != nil || files.Paths == nil {
			shared.Error(w, 503, "WORKSPACE_FILES_UNAVAILABLE")
			return
		}
		shared.JSON(w, 200, files)
		return
	}
	var file shared.FileHandoff
	switch {
	case err != nil:
		shared.Error(w, 503, "WORKSPACE_UNAVAILABLE")
	case status == 413:
		shared.Error(w, status, "WORKSPACE_FILE_TOO_LARGE")
	case status == 400 || status == 404:
		shared.Error(w, status, "FILE_UNAVAILABLE")
	case status != 200 || json.Unmarshal(data, &file) != nil || file.Path != input.Path || len(file.Content) > shared.FileReviewLimit:
		shared.Error(w, 503, "FILE_UNAVAILABLE")
	default:
		shared.JSON(w, 200, file)
	}
}

func (s *Server) projectCheckout(w http.ResponseWriter, r *http.Request, repo orchestration.Repository, in shared.ProjectBrowseRequest) {
	actor, ok := s.projectHumanActor(w, r)
	if !ok {
		return
	}
	project, id := r.PathValue("id"), r.PathValue("checkout")
	if s.cfg.SharedWorkspaceID != "" || !shared.ValidID(id) {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return
	}
	review := in.Query.Review
	if review != nil && id == "main" {
		requestFailure.write(w, invalidRequest)
		return
	}
	var item shared.WorkItem
	if id != "main" {
		if review != nil && !in.ReadOnly() {
			unlock := s.operations.Lock("work:"+id, "feature:"+project)
			defer unlock()
		}
		var err error
		item, err = repo.Work(r.Context(), project, id)
		if err != nil {
			workFailure.write(w, err)
			return
		}
		if item.FileSpace != "worktree" {
			shared.Error(w, 404, "WORKTREE_UNAVAILABLE")
			return
		}
	}
	if review != nil && review.UsesReviewTargets() {
		f, err := s.Store.WorkFeature(r.Context(), project, id)
		if err != nil && !errors.Is(err, store.ErrNotFound) {
			storageFailure.write(w, err)
			return
		}
		review.Targets = f.Targets
	}
	var mutationVersion, mutationEvent string
	if review != nil && !in.ReadOnly() {
		// Hosted administrators act under their own identity. Platform access
		// cannot substitute for the named controller or project membership.
		if principalFrom(r).human.ID != "" {
			if review.Action != "approve" && item.ControllerID != actor {
				shared.Error(w, 403, "AGENT_CONTROLLER_REQUIRED")
				return
			}
			if _, err := s.Store.MemberRole(r.Context(), project, actor); err != nil {
				shared.Error(w, 403, "ACTIVE_MEMBER_REQUIRED")
				return
			}
		}
		if shared.Active(item.State) || item.State == "dispatching" || item.State == "blocked" {
			shared.Error(w, 409, "WORKTREE_RUN_ACTIVE")
			return
		}
		reviewable := item.State == "awaiting_review" ||
			(item.State == "completed" && review.Action == "approve") ||
			(item.State == "changes_requested" && review.FileMutation())
		if review.Attempt != "" && (review.Attempt != item.LatestAttemptID || !reviewable) {
			shared.Error(w, 409, "WORK_STATE_CONFLICT")
			return
		}
		switch {
		case review.FileMutation():
			// An unnamed local operator may edit unassigned local work only.
			if item.ControllerID != principalFrom(r).human.ID {
				shared.Error(w, 403, "AGENT_CONTROLLER_REQUIRED")
				return
			}
			// Deletion acknowledges the original bytes, including for empty
			// files. Creation and replacement acknowledge the bytes written.
			if review.Action == "delete" {
				mutationVersion = review.Version
			} else {
				mutationVersion = fmt.Sprintf("%x", sha256.Sum256([]byte(review.Message)))
			}
			if review.Action == "edit" && mutationVersion == review.Version {
				shared.Error(w, 409, "WORKTREE_EDIT_UNCHANGED")
				return
			}
			mutationEvent = map[string]string{"create": "created_file", "edit": "edited_file", "delete": "deleted_file"}[review.Action]
		case review.Action == "approve":
			if item.ReviewerID != "" && actor != item.ReviewerID {
				shared.Error(w, 403, "ASSIGNED_REVIEWER_REQUIRED")
				return
			}
			if !s.checkReviewDiscussion(w, r, item) || !s.checkFeatureReview(w, r, item, *review) {
				return
			}
			// Approval reads the proposed trees under the project lock. Never
			// forward it as the worker's historical commit-and-merge action.
			in.Query.Review = &shared.WorktreeReviewRequest{Action: "approval-preview", Targets: review.Targets}
		case review.Action == "discard":
			// Only the controller can abandon the task. Discard never writes
			// Main or counts as an approval.
		case review.Action == "integrate":
			a := item.Approval
			if a == nil || a.IntegratedAt != nil || a.Attempt != review.Attempt || a.Version != review.Version || a.Reviewer == "" || (item.ReviewerID != "" && a.Reviewer != item.ReviewerID) {
				shared.Error(w, 409, "WORKTREE_APPROVAL_REQUIRED")
				return
			}
			if a.Reviewer != "operator" {
				if _, err := s.Store.MemberRole(r.Context(), project, a.Reviewer); err != nil {
					shared.Error(w, 409, "WORKTREE_REVIEWER_INACTIVE")
					return
				}
			}
			if !s.checkReviewDiscussion(w, r, item) || !s.checkIntegrationDependencies(w, r, repo, project, id) || !s.checkFeatureReview(w, r, item, *review) {
				return
			}
			// The worker verifies the approved version again under its Git lock.
			integrate := *review
			integrate.Action = "approve"
			in.Query.Review = &integrate
		case review.Action == "commit":
			// Local commits affect only this task. A changed tree or head
			// invalidates the approval at the next version check.
		default:
			// Legacy per-repository and merge-all routes cannot publish without
			// an approved, versioned, whole-thread decision.
			shared.Error(w, 409, "WORKTREE_APPROVAL_REQUIRED")
			return
		}
		if review.Action != "approve" {
			// A partial integration can move Main even if the final write fails.
			defer s.featureChecks.invalidate(project)
		}
	}
	s.browseProjectCheckout(w, r, in, func(data []byte) {
		if mutationEvent != "" {
			var result shared.RepositoryView
			if json.Unmarshal(data, &result) != nil || result.Review == nil || result.Review.Version != mutationVersion {
				shared.Error(w, 503, "REPOSITORY_VIEW_UNAVAILABLE")
				return
			}
			if err := s.reopenCandidate(r.Context(), item, actor, mutationEvent, review.Path); err != nil {
				storageFailure.write(w, err)
				return
			}
			updated := item
			updated.Approval = nil
			// Keep feedback on the original attempt. The corrected tree needs
			// a fresh decision but does not require another agent run.
			updated.State = "awaiting_review"
			updated.UpdatedAt = s.now().UTC()
			if err := repo.ReplaceWork(r.Context(), item, updated); err != nil {
				workFailure.write(w, err)
				return
			}
		}
		if review != nil && (review.Action == "approve" || review.Action == "integrate" || review.Action == "discard") {
			var result shared.RepositoryView
			if json.Unmarshal(data, &result) != nil || result.Review == nil || result.Review.Version == "" {
				shared.Error(w, 503, "REPOSITORY_VIEW_UNAVAILABLE")
				return
			}
			if result.Review.Version != review.Version || (item.State == "completed" && !result.Review.Uncommitted && result.Review.CommitsAhead == 0) {
				shared.Error(w, 409, "WORKTREE_REVIEW_CHANGED")
				return
			}
			if review.Action == "approve" && len(result.Review.Conflicts) > 0 {
				shared.Error(w, 409, "WORKTREE_MERGE_CONFLICT")
				return
			}
			var err error
			if review.Action == "discard" {
				_, err = repo.ReviewRevisionBy(r.Context(), project, id, "closed", review.Attempt, actor, "", s.now())
			} else {
				err = repo.RecordWorktreeDecision(r.Context(), item, *review, *result.Review, actor, s.now())
			}
			if err != nil {
				workFailure.write(w, err)
				return
			}
		}
		writeProjectCheckout(w, in, data)
	})
}

func (s *Server) tryProjectReader(w http.ResponseWriter, r *http.Request, project string, in shared.ProjectBrowseRequest, hasWorker bool, respond func([]byte)) bool {
	reader, ok := s.Runtime.(interface {
		BrowseProject(context.Context, string, shared.ProjectBrowseRequest) (int, []byte, error)
	})
	if !ok {
		return false
	}
	status, data, err := reader.BrowseProject(r.Context(), project, in)
	if err != nil {
		return false
	}
	switch status {
	case 200:
		respond(data)
		return true
	case 413:
		shared.Error(w, status, "WORKSPACE_FILE_TOO_LARGE")
		return true
	case 404, 409:
		if status == 409 && writeReviewError(w, in, data) {
			return true
		}
		var problem shared.APIError
		if json.Unmarshal(data, &problem) == nil &&
			(status == 404 && problem.Code == "FILE_UNAVAILABLE" ||
				status == 409 && !hasWorker && problem.Code == "REPOSITORY_CLONE_REQUIRES_WORKER") {
			shared.Error(w, status, problem.Code)
			return true
		}
	}
	return false
}

func writeProjectCheckout(w http.ResponseWriter, in shared.ProjectBrowseRequest, data []byte) {
	switch in.Action {
	case "repository":
		var result shared.RepositoryView
		if json.Unmarshal(data, &result) == nil && (in.Query.Review == nil || result.Review != nil && result.Review.Version != "") {
			if req := in.Query.Review; req != nil && req.FileSide != "" {
				file := result.Review.File
				if result.Review.Version != req.Version || file == nil || file.Path != req.Path || len(file.Content) > shared.FileReviewLimit {
					break
				}
			}
			shared.JSON(w, 200, result)
			return
		}
	case "list":
		var files shared.WorkspaceFiles
		if json.Unmarshal(data, &files) == nil && files.Paths != nil {
			shared.JSON(w, 200, files)
			return
		}
	case "inspect":
		var file shared.FileHandoff
		if json.Unmarshal(data, &file) == nil && file.Path == in.Path && len(file.Content) <= shared.FileReviewLimit {
			shared.JSON(w, 200, file)
			return
		}
	}
	shared.Error(w, 503, "REPOSITORY_VIEW_UNAVAILABLE")
}

func writeReviewError(w http.ResponseWriter, in shared.ProjectBrowseRequest, data []byte) bool {
	if in.Query.Review == nil {
		return false
	}
	var problem shared.APIError
	if json.Unmarshal(data, &problem) != nil {
		return false
	}
	switch problem.Code {
	case "WORKTREE_STAGED_CHANGES", "WORKTREE_DISCARD_UNAVAILABLE", "WORKTREE_EDIT_UNAVAILABLE", "WORKTREE_REVIEW_CHANGED", "WORKTREE_MERGE_CONFLICT", "WORKTREE_MAIN_DIRTY", "WORKTREE_REVIEW_UNAVAILABLE":
		shared.Error(w, 409, problem.Code)
		return true
	}
	return false
}

// The caller must already have project access. A nil worker on success
// selects the project checkout, which can outlive the original worker.
func (s *Server) workFileTarget(r *http.Request, item shared.WorkItem) (*shared.Workspace, error) {
	p := principalFrom(r)
	if item.FileSpace == "worktree" && p.subscriptionOwner() != "" {
		return nil, nil
	}
	if item.FileSpace != "worktree" && (!workChatOwner(p, item) || !ownsSpecification(p, item)) {
		return nil, notFound
	}
	ws, err := s.Store.Workspace(r.Context(), item.WorkspaceID)
	if err != nil || !s.workspaceInProject(ws, item.ProjectID) || (item.FileSpace != "worktree" && !privateChatTarget(p, ws)) {
		return nil, notFound
	}
	return &ws, nil
}

func (s *Server) browseWorkFiles(w http.ResponseWriter, r *http.Request) error {
	repo := s.workRepository()

	project, ok := s.ProjectForRequest(w, r, r.URL.Query().Get("project_id"))
	if !ok {
		return nil
	}
	if project == "" {
		shared.Error(w, 400, "PROJECT_REQUIRED")
		return nil
	}
	if s.cfg.SharedWorkspaceID != "" && !s.admin(w, r) {
		return nil
	}
	ctx := r.Context()
	item, err := repo.Work(ctx, project, r.PathValue("id"))
	if err != nil {
		return workFailure.wrap(err)
	}
	ws, err := s.workFileTarget(r, item)
	if err != nil {
		return err
	}
	if ws == nil {
		r.SetPathValue("checkout", item.ID)
		r.SetPathValue("id", project)
		s.browseProjectWorkFiles(w, r)
		return nil
	}
	if ws.ProjectWorktrees && item.FileSpace == "" && !s.sharedWorkspace(*ws) {
		// A new work item has no files until dispatch creates its worktree.
		// Historical attempts without a placement still use the private root.
		pending := item.LatestAttemptID == ""
		if !pending {
			a, err := repo.Attempt(ctx, project, item.ID, item.LatestAttemptID)
			if err != nil {
				return workFailure.wrap(err)
			}
			pending = a.FileSpace == "auto"
		}
		if pending {
			if r.Method == http.MethodGet {
				shared.JSON(w, 200, shared.WorkspaceFiles{Paths: []string{}})
			} else {
				shared.Error(w, 404, "FILE_UNAVAILABLE")
			}
			return nil
		}
	}
	s.browseCheckout(w, r, *ws, item.CheckoutEndpoint("/v1/files"))
	return nil
}

func (s *Server) browseProjectWorkFiles(w http.ResponseWriter, r *http.Request) {
	repo := s.workRepository()

	in := shared.ProjectBrowseRequest{Action: "list"}
	if r.Method == http.MethodPost {
		var file struct {
			Path string `json:"path"`
		}
		if !decodeRouteBody(w, r, &file) {
			return
		}
		in.Action = "inspect"
		in.Path = file.Path
	}
	s.projectCheckout(w, r, repo, in)
}

func (s *Server) postProjectCheckoutRepository(w http.ResponseWriter, r *http.Request) error {
	repo := s.workRepository()

	var query shared.RepositoryQuery
	if !decodeRouteBody(w, r, &query) {
		return nil
	}
	if query.Candidate != nil || query.Review != nil && (query.Review.Targets != nil || query.Review.Action == "security-scan") || !query.Valid() {
		return invalidRequest
	}
	if query.Remote != nil && !s.projectAdmin(w, r, r.PathValue("id")) {
		return nil
	}
	s.projectCheckout(w, r, repo, shared.ProjectBrowseRequest{Action: "repository", Query: query})
	return nil
}

func (s *Server) browseProjectCheckout(w http.ResponseWriter, r *http.Request, in shared.ProjectBrowseRequest, respond func([]byte)) {
	project, id := r.PathValue("id"), r.PathValue("checkout")
	meta, err := s.Store.Project(r.Context(), project)
	if err != nil {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return
	}
	in.Checkout = id
	in.Repositories = meta.Repositories
	if !in.Valid() {
		requestFailure.write(w, invalidRequest)
		return
	}
	items, err := s.Store.Workspaces(r.Context())
	if err != nil {
		storageFailure.write(w, err)
		return
	}
	var worker *shared.Workspace
	for i := range items {
		ws := &items[i]
		if ws.ProjectID != project || ws.Shared || !ws.ProjectWorktrees {
			continue
		}
		if worker == nil || ws.Ready {
			worker = ws
		}
		if ws.Ready {
			break
		}
	}
	// Prefer the current project reader for graph metadata even when an older worker is running.
	graph := in.Action == "repository" && r.URL.Query().Get("view") == "graph" && in.Query.Review == nil && in.Query.Remote == nil && in.Query.Commit == "" && !in.Query.Files
	triedReader := worker == nil || !worker.Ready || graph
	if triedReader && !in.Query.Compare && s.tryProjectReader(w, r, project, in, worker != nil, respond) {
		return
	}
	if worker == nil && in.Query.Compare {
		shared.Error(w, 409, "REMOTE_CHECK_REQUIRES_WORKER")
		return
	}
	if worker == nil {
		shared.Error(w, 503, "WORKTREE_UNAVAILABLE")
		return
	}
	s.browseWorkerCheckout(w, r, worker, in, triedReader, project, respond)
}

func (s *Server) browseWorkerCheckout(w http.ResponseWriter, r *http.Request, worker *shared.Workspace, in shared.ProjectBrowseRequest, triedReader bool, project string, respond func([]byte)) {
	unlock := s.operations.Lock(worker.ID)
	defer unlock()
	if err := s.Service.ObserveTask(r.Context(), worker); err != nil {
		// The worker may have been released while this read waited for its
		// lock. Project storage remains available for saved worktree reviews.
		if !triedReader && !in.Query.Compare && in.ReadOnly() && s.tryProjectReader(w, r, project, in, true, respond) {
			return
		}
		shared.Error(w, 503, "WORKSPACE_UNAVAILABLE")
		return
	}
	method := "POST"
	path := "/v1/worktrees/" + in.Checkout + "/"
	var body []byte
	switch in.Action {
	case "repository":
		path += "repository"
		body, _ = json.Marshal(in.Query)
	case "list":
		method = "GET"
		path += "files"
	case "inspect":
		path += "files/inspect"
		body, _ = json.Marshal(map[string]string{"path": in.Path})
	}
	status, data, err := s.Runtime.Agent(r.Context(), worker.ID, method, path, body)
	if err != nil || status != 200 {
		// Older workers may reject the action or request size before writing
		// anything. Never retry a mutation after a transport error.
		review := in.Query.Review
		rejected := review != nil && (status == 400 || status == 404 || status == 413 && review.FileMutation())
		if err == nil && rejected && !triedReader && s.tryProjectReader(w, r, project, in, true, respond) {
			return
		}
		switch status {
		case 409:
			if writeReviewError(w, in, data) {
				return
			}
			var problem shared.APIError
			if json.Unmarshal(data, &problem) == nil && (problem.Code == "REPOSITORY_CLONE_FAILED" || problem.Code == "REPOSITORY_CLONE_REQUIRES_WORKER") {
				shared.Error(w, status, problem.Code)
				return
			}
			if in.Query.Compare {
				shared.Error(w, 409, "REMOTE_CHECK_FAILED")
			} else {
				shared.Error(w, 409, "REPOSITORY_VIEW_UNAVAILABLE")
			}
		case 413:
			// A running worker may still use the old 1 MiB inspection limit.
			if in.Action == "inspect" && !triedReader && s.tryProjectReader(w, r, project, in, true, respond) {
				return
			}
			shared.Error(w, 413, "WORKSPACE_FILE_TOO_LARGE")
		case 404:
			shared.Error(w, 404, "FILE_UNAVAILABLE")
		default:
			shared.Error(w, 503, "REPOSITORY_VIEW_UNAVAILABLE")
		}
		return
	}
	respond(data)
}

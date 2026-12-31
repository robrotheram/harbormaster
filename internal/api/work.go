package api

import (
	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/projectfiles"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
)

func (s *Server) registerWork(mux *shared.ManagementMux) {
	repo := s.workRepository()
	s.registerWorkExecution(mux, repo)
	s.registerWorkConversation(mux)
	s.registerWorkResponsibility(mux)
	shared.GetWorkItems.Register(mux, handleRequest(s.getWorkItems))
	shared.GetWorkItem.Register(mux, handleRequest(s.getWorkItem))
	shared.PostWorkItemProfile.Register(mux, handleRequest(s.postWorkItemProfile))
	shared.PostWorkItemArchive.Register(mux, handleRequest(s.postWorkItemArchive))
	shared.PostWorkItemCancel.Register(mux, handleRequest(s.postWorkItemCancel))

	shared.PostWorkItems.Register(mux, handleRequest(s.postWorkItems))
}

type workItemCreate struct {
	Provider        string   `json:"provider,omitempty"`
	Model           string   `json:"model,omitempty"`
	ReasoningEffort string   `json:"reasoning_effort,omitempty"`
	Instruction     *string  `json:"instruction,omitempty"`
	EmptyThread     bool     `json:"empty_thread,omitempty"`
	Presentation    string   `json:"presentation,omitempty"`
	ArtifactPaths   []string `json:"artifact_paths"`
	ProjectID       string   `json:"project_id"`
	WorkspaceID     string   `json:"workspace_id"`
	Path            string   `json:"specification_path"`
	Digest          string   `json:"specification_digest"`
	Kind            string   `json:"kind"`
	Key             string   `json:"idempotency_key"`
}

func (s *Server) createWorkItem(ctx context.Context, actor principal, input workItemCreate) (shared.WorkItem, bool, error) {
	if err := s.authorizeProject(ctx, actor, input.ProjectID); err != nil {
		return shared.WorkItem{}, false, err
	}
	repo := s.workRepository()
	if !shared.ValidWorkSelection(input.Provider, input.Model) || !shared.ValidReasoningEffort(input.Provider, input.ReasoningEffort) || !shared.ValidKey(input.Key) || !shared.ValidID(input.ProjectID) || (input.Presentation != "" && input.Presentation != "interactive-v1") {
		return shared.WorkItem{}, false, invalidRequest
	}
	unlock := s.operations.Lock("work-create:" + input.ProjectID + ":" + input.Key)
	defer unlock()
	if input.EmptyThread && (input.Instruction != nil || input.Path != "" || input.Digest != "") {
		return shared.WorkItem{}, false, orchestration.ErrInvalidWork
	}
	if input.Instruction != nil && (len(*input.Instruction) == 0 || len(*input.Instruction) > 65536 || input.Path != "" || input.Digest != "") {
		return shared.WorkItem{}, false, invalidRequest
	}
	// Validate operational references before allocating any private resources.
	if !input.EmptyThread && input.Instruction == nil {
		if !transferableFile(input.Path) || len(input.Digest) != 64 || input.Digest != strings.ToLower(input.Digest) {
			return shared.WorkItem{}, false, invalidRequest
		}
		if _, err := hex.DecodeString(input.Digest); err != nil {
			return shared.WorkItem{}, false, invalidRequest
		}
	}
	if !shared.ValidWorkKind(input.Kind) || len(input.ArtifactPaths) > 32 {
		return shared.WorkItem{}, false, invalidRequest
	}
	for _, p := range input.ArtifactPaths {
		if !transferableFile(p) {
			return shared.WorkItem{}, false, invalidRequest
		}
	}
	if input.WorkspaceID == "" && s.cfg.SharedWorkspaceID != "" {
		input.WorkspaceID = s.cfg.SharedWorkspaceID
	}
	if input.WorkspaceID != "" {
		ws, err := s.Store.Workspace(ctx, input.WorkspaceID)
		if err != nil || !s.workspaceInProject(ws, input.ProjectID) || !privateChatTarget(actor, ws) {
			return shared.WorkItem{}, false, notFound
		}
		if err := checkTaskTemplate(ws, input.Provider); err != nil {
			return shared.WorkItem{}, false, err
		}
	}
	if len(input.ArtifactPaths) == 0 {
		input.ArtifactPaths = nil
	}
	return s.persistWorkRequest(input, repo, ctx, actor)
}

type workWorkspaceCreateError struct{ error }

func (e workWorkspaceCreateError) Unwrap() error { return e.error }

func (s *Server) workListParams(w http.ResponseWriter, r *http.Request) (project, after string, ok bool) {
	query := r.URL.Query()
	project, ok = s.ProjectForRequest(w, r, query.Get("project_id"))
	if !ok {
		return "", "", false
	}
	if project == "" {
		shared.Error(w, 400, "PROJECT_REQUIRED")
		return "", "", false
	}
	after = query.Get("after")
	if query.Has("after") && (len(query["after"]) != 1 || !shared.ValidID(after) || !strings.HasPrefix(after, "work_")) {
		requestFailure.write(w, invalidRequest)
		return "", "", false
	}
	return project, after, true
}

func (s *Server) getWorkItems(w http.ResponseWriter, r *http.Request) error {
	project, after, ok := s.workListParams(w, r)
	if !ok {
		return nil
	}
	items, next, err := s.workItemsForViewer(r, project, after)
	if err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, struct {
		Items       []shared.WorkItem `json:"items"`
		Next        string            `json:"next,omitempty"`
		FirstPrompt bool              `json:"first_prompt"`
	}{items, next, true})
	return nil
}

// Conversation ownership does not grant access to a legacy worker's files.
// Keep this viewer-specific capability out of persisted work metadata.
func (s *Server) writeWorkDetail(w http.ResponseWriter, r *http.Request, item shared.WorkItem) {
	p := principalFrom(r)
	canBrowse := false
	if item.WorkspaceID != "" && (s.cfg.SharedWorkspaceID == "" || p.admin) {
		_, err := s.workFileTarget(r, item)
		canBrowse = err == nil
	}
	shared.JSON(w, 200, struct {
		shared.WorkItem
		CanBrowseFiles bool `json:"can_browse_files"`
	}{workForReader(p, item), canBrowse})
}

func (s *Server) getWorkItem(w http.ResponseWriter, r *http.Request) error {
	repo := s.workRepository()

	project, ok := s.ProjectForRequest(w, r, r.URL.Query().Get("project_id"))
	if !ok {
		return nil
	}
	if project == "" || !shared.ValidID(r.PathValue("id")) {
		return invalidRequest
	}
	item, err := repo.Work(r.Context(), project, r.PathValue("id"))
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		} else {
			storageFailure.write(w, err)
		}
		return nil
	}
	if visible, err := s.visibleWork(r, item); err != nil {
		return storageFailure.wrap(err)
	} else if !visible {
		return notFound
	}
	// Keep the historical ID for attempts, files and history. The flag describes the next execution.
	item.AutomaticWorker, err = s.usesProjectAgent(r, item)
	if err != nil {
		return storageFailure.wrap(err)
	}
	s.writeWorkDetail(w, r, item)
	return nil
}

func (s *Server) postWorkItemProfile(w http.ResponseWriter, r *http.Request) error {
	var input struct {
		ProjectID       string `json:"project_id"`
		Profile         string `json:"profile"`
		ExpectedProfile string `json:"expected_profile"`
		ExpectedAttempt string `json:"expected_attempt_id"`
	}
	if !decodeRouteBody(w, r, &input) || !s.AuthorizeProject(w, r, input.ProjectID) {
		return nil
	}
	id := r.PathValue("id")
	if !shared.ValidID(id) || !shared.ValidWorkspaceProfile(input.Profile) || !shared.ValidWorkspaceProfile(input.ExpectedProfile) {
		return invalidRequest
	}
	unlock := s.operations.Lock("work:" + id)
	defer unlock()
	repo := s.workRepository()
	item, err := repo.Work(r.Context(), input.ProjectID, id)
	if err != nil {
		return workFailure.wrap(err)
	}
	if !s.checkWorkController(w, r, item) {
		return nil
	}
	if !workChatOwner(principalFrom(r), item) {
		return notFound
	}
	if !shared.ValidWorkspaceProfile(item.Kind) {
		return invalidRequest
	}
	if item.LatestAttemptID != input.ExpectedAttempt || (item.WorkspaceProfile() != input.ExpectedProfile && item.WorkspaceProfile() != input.Profile) {
		shared.Error(w, 409, "WORK_STATE_CONFLICT")
		return nil
	}
	if item.WorkspaceProfile() != input.Profile {
		switch item.State {
		case "draft", "planned", "in_progress", "awaiting_review", "changes_requested", "completed", "closed", "failed", "cancelled":
		default:
			shared.Error(w, 409, "WORK_PROFILE_BUSY")
			return nil
		}
		updated := item
		updated.Profile = input.Profile
		if updated.Profile == item.Kind {
			updated.Profile = ""
		}
		if err = repo.ReplaceWork(r.Context(), item, updated); err != nil {
			return workFailure.wrap(err)
		}
		item = updated
	}
	item.AutomaticWorker, err = s.usesProjectAgent(r, item)
	if err != nil {
		return storageFailure.wrap(err)
	}
	s.writeWorkDetail(w, r, item)
	return nil
}

func (s *Server) postWorkItemArchive(w http.ResponseWriter, r *http.Request) error {
	repo := s.workRepository()

	var input struct {
		ProjectID string `json:"project_id"`
		Archived  *bool  `json:"archived"`
	}
	if !decodeRouteBody(w, r, &input) || !s.AuthorizeProject(w, r, input.ProjectID) {
		return nil
	}
	id := r.PathValue("id")
	if !shared.ValidID(id) || input.Archived == nil {
		return invalidRequest
	}
	unlock := s.operations.Lock("work:" + id)
	defer unlock()
	item, err := repo.Work(r.Context(), input.ProjectID, id)
	if err != nil {
		return workFailure.wrap(err)
	}
	if !s.checkWorkController(w, r, item) {
		return nil
	}
	if !workChatOwner(principalFrom(r), item) {
		return notFound
	}
	item, err = repo.SetWorkArchived(r.Context(), item, *input.Archived)
	if err != nil {
		return workFailure.wrap(err)
	}
	s.writeWorkDetail(w, r, item)
	return nil
}

func (s *Server) postWorkItemCancel(w http.ResponseWriter, r *http.Request) error {
	repo := s.workRepository()

	var input struct {
		ProjectID string `json:"project_id"`
	}
	if !decodeRouteBody(w, r, &input) || !s.AuthorizeProject(w, r, input.ProjectID) {
		return nil
	}
	if !shared.ValidID(r.PathValue("id")) {
		return invalidRequest
	}
	unlock := s.operations.Lock("work:" + r.PathValue("id"))
	defer unlock()
	if !s.authorizeWorkController(w, r, input.ProjectID, r.PathValue("id"), repo) {
		return nil
	}
	item, err := repo.CancelWork(r.Context(), input.ProjectID, r.PathValue("id"), s.now())
	if errors.Is(err, orchestration.ErrConflict) {
		shared.Error(w, 409, "WORK_STATE_CONFLICT")
		return nil
	}
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		} else {
			storageFailure.write(w, err)
		}
		return nil
	}
	shared.JSON(w, 200, workForReader(principalFrom(r), item))
	return nil
}

func (s *Server) postWorkItems(w http.ResponseWriter, r *http.Request) error {
	var input struct {
		workItemCreate
		First *shared.FirstPrompt `json:"first_prompt,omitempty"`
	}
	if !decodeRouteBody(w, r, &input) {
		return nil
	}
	if input.First != nil && (!input.EmptyThread || input.Kind != "software" || !input.First.Valid()) {
		return invalidRequest
	}
	actor := principalFrom(r)
	item, created, err := s.createWorkItem(r.Context(), actor, input.workItemCreate)
	if err != nil {
		return requestFailure.wrap(err)
	}
	if first := input.First; first != nil {
		// Keep the two existing idempotency boundaries. If the second step
		// fails, the same creation key reopens the draft for model selection.
		return s.continueWorkItem(w, r, item.ID, continueWorkInput{
			ProjectID: input.ProjectID, Instruction: first.Instruction, Key: first.Key,
		})
	}
	shared.JSON(w, createStatus(created), workForReader(actor, item))
	return nil
}

func (s *Server) persistWorkRequest(input workItemCreate, repo orchestration.Repository, ctx context.Context, actor principal) (shared.WorkItem, bool, error) {
	fingerprintBody, _ := json.Marshal(input)
	fingerprint := sha256.Sum256(fingerprintBody)
	if err := repo.ClaimWorkRequest(ctx, input.ProjectID, input.Key, hex.EncodeToString(fingerprint[:])); err != nil {
		if errors.Is(err, orchestration.ErrConflict) {
			return shared.WorkItem{}, false, shared.CodedError{Status: http.StatusConflict, Code: "IDEMPOTENCY_CONFLICT"}
		}
		return shared.WorkItem{}, false, storageUnavailable
	}

	if input.EmptyThread || actor.subscriptionOwner() != "" {
		item, err := repo.WorkByCreateKey(ctx, input.ProjectID, input.Key)
		if err == nil {
			if !workChatOwner(actor, item) {
				return shared.WorkItem{}, false, notFound
			}
			return item, false, nil
		}
		if !errors.Is(err, store.ErrNotFound) {
			return shared.WorkItem{}, false, storageUnavailable
		}
	}
	if input.WorkspaceID == "" {
		req := workspaceCreate{Project: input.ProjectID, ProjectAgent: true}
		if !input.EmptyThread && actor.subscriptionOwner() == "" {
			// Keep the dedicated environment contract for standalone API jobs.
			hash := sha256.Sum256([]byte(input.ProjectID + "\x00" + input.Key))
			req = workspaceCreate{Project: input.ProjectID, Key: "work-" + hex.EncodeToString(hash[:]), AgentKind: "codex", TemplateID: "development-v1"}
		}
		allocated, _, err := s.createWorkspace(ctx, actor, req)
		if err != nil {
			return shared.WorkItem{}, false, workWorkspaceCreateError{err}
		}
		input.WorkspaceID = allocated.ID
	}
	ws, err := s.Store.Workspace(ctx, input.WorkspaceID)
	if err != nil || !s.workspaceInProject(ws, input.ProjectID) || !privateChatTarget(actor, ws) {
		return shared.WorkItem{}, false, notFound
	}
	if input.Instruction != nil {
		hash := sha256.Sum256([]byte(input.ProjectID + "\x00" + input.Key))
		input.Path = "work-requests/" + hex.EncodeToString(hash[:]) + ".md"
		instruction := *input.Instruction
		if input.Presentation == "interactive-v1" {
			instruction = "Workbench presentation: interactive-v1.\n" + visualizationGuidance + "\n\nCurrent request:\n" + instruction
		}
		if len(instruction) > 65536 {
			return shared.WorkItem{}, false, invalidRequest
		}
		digest := sha256.Sum256([]byte(instruction))
		input.Digest = hex.EncodeToString(digest[:])
		if ws.PersonalAgent() {
			if err := projectfiles.SaveArchive(ctx, s.cfg.ProjectFiles, inputKey(ws.ProjectID, input.Path), []byte(instruction)); err != nil {
				return shared.WorkItem{}, false, storageUnavailable
			}
		} else {
			release := s.operations.Lock(ws.ID)
			defer release()
			if err := s.Service.Start(ctx, &ws); err != nil {
				return shared.WorkItem{}, false, runtimeFailure.wrap(err)
			}
			if err := s.publishConversationFile(ctx, ws, input.Path, []byte(instruction)); err != nil {
				return shared.WorkItem{}, false, err
			}
		}
	}
	item, created, err := repo.CreateWork(ctx, shared.WorkItem{ChatOwnerID: chatActor(actor), AutomaticWorker: ws.PersonalAgent(), ControllerID: actor.human.ID, Provider: input.Provider, Model: input.Model, ReasoningEffort: input.ReasoningEffort, ArtifactPaths: input.ArtifactPaths, ProjectID: input.ProjectID, WorkspaceID: input.WorkspaceID, SpecificationPath: input.Path, SpecificationDigest: input.Digest, Kind: input.Kind, CreatedAt: s.now()}, input.Key)
	if errors.Is(err, orchestration.ErrConflict) {
		return shared.WorkItem{}, false, shared.CodedError{Status: http.StatusConflict, Code: "IDEMPOTENCY_CONFLICT"}
	}
	if err != nil {
		if errors.Is(err, orchestration.ErrInvalidWork) {
			return shared.WorkItem{}, false, invalidRequest
		}
		return shared.WorkItem{}, false, storageUnavailable
	}
	return item, created, nil
}

// Work and board lists show the same next target as the thread detail.
// Many legacy threads can share one physical worker.
func (s *Server) workItemsForViewer(r *http.Request, project, after string) ([]shared.WorkItem, string, error) {
	repo := s.workRepository()
	var items []shared.WorkItem
	var next string
	for {
		page, cursor, err := repo.WorkItemsPage(r.Context(), project, after)
		if err != nil {
			return nil, "", err
		}
		items = page[:0]
		for _, item := range page {
			visible, err := s.visibleWork(r, item)
			if err != nil {
				return nil, "", err
			}
			if visible {
				items = append(items, item)
			}
		}
		if cursor == "" {
			break
		}
		// Never use an unpublished conversation ID as a public cursor.
		if len(items) > 0 {
			next = items[len(items)-1].ID
			break
		}
		after = cursor
	}
	deleted := make(map[string]bool)
	for i, item := range items {
		items[i] = workForReader(principalFrom(r), item)
		if item.AutomaticWorker || item.WorkspaceID == "" {
			continue
		}
		automatic, seen := deleted[item.WorkspaceID]
		if !seen {
			var err error
			automatic, err = s.usesProjectAgent(r, item)
			if err != nil {
				return nil, "", err
			}
			deleted[item.WorkspaceID] = automatic
		}
		items[i].AutomaticWorker = automatic
	}
	return items, next, nil
}

// Older threads kept a physical worker ID even after that worker was deleted.
// Resolve only an implicit target. A missing, inaccessible or cross-project
// worker is never sufficient evidence to move the thread.
func (s *Server) usesProjectAgent(r *http.Request, item shared.WorkItem) (bool, error) {
	if item.AutomaticWorker {
		return true, nil
	}
	if item.WorkspaceID == "" || s.cfg.SharedWorkspaceID != "" || principalFrom(r).subscriptionOwner() == "" {
		return false, nil
	}
	return s.Store.DeletedWorkspaceInProject(r.Context(), item.ProjectID, item.WorkspaceID)
}

// Resolve a logical agent again for each new run. A stopped worker keeps its
// identity. Deletion or a controller handoff selects a fresh personal home.
func (s *Server) personalWorkTarget(r *http.Request, item shared.WorkItem) (string, error) {
	actor := principalFrom(r)
	if actor.subscriptionOwner() == "" || s.cfg.SharedWorkspaceID != "" {
		return "", notFound
	}
	ws, _, err := s.createWorkspace(r.Context(), actor, workspaceCreate{Project: item.ProjectID, ProjectAgent: true})
	return ws.ID, err
}

func (s *Server) workRepository() orchestration.Repository {
	return orchestration.Repository{DB: s.Store.DB, CheckoutTargets: store.CheckoutTargets}
}

// Check under the worker lock before publishing a request or binding a planned
// task. A busy agent leaves the task available for another worker.
func (s *Server) checkProjectAgentAvailable(ctx context.Context, ws shared.Workspace) error {
	if !ws.ProjectAgent {
		return nil
	}
	busy, err := s.workRepository().WorkspaceInUse(ctx, ws.ID)
	if err != nil {
		return storageFailure.wrap(err)
	}
	if busy {
		return shared.CodedError{Status: http.StatusConflict, Code: "WORKSPACE_BUSY"}
	}
	return nil
}

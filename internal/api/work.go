package api

import (
	"agent-workbench/internal/orchestration"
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
	repo := orchestration.Repository{DB: s.Store.DB}
	s.registerWorkExecution(mux, repo)
	s.registerWorkConversation(mux, repo)
	s.registerWorkResponsibility(mux, repo)
	shared.GetWorkItems.Register(mux, func(w http.ResponseWriter, r *http.Request) {
		project, ok := s.ProjectForRequest(w, r, r.URL.Query().Get("project_id"))
		if !ok {
			return
		}
		if project == "" {
			shared.Error(w, 400, "PROJECT_REQUIRED")
			return
		}
		items, err := repo.WorkItems(r.Context(), project)
		if err != nil {
			shared.Error(w, 503, "STORAGE_UNAVAILABLE")
			return
		}
		shared.JSON(w, 200, map[string]any{"items": items})
	})
	shared.GetWorkItem.Register(mux, func(w http.ResponseWriter, r *http.Request) {
		project, ok := s.ProjectForRequest(w, r, r.URL.Query().Get("project_id"))
		if !ok {
			return
		}
		if project == "" || !shared.ValidID(r.PathValue("id")) {
			shared.Error(w, 400, "INVALID_REQUEST")
			return
		}
		item, err := repo.Work(r.Context(), project, r.PathValue("id"))
		if err != nil {
			if errors.Is(err, store.ErrNotFound) {
				shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
			} else {
				shared.Error(w, 503, "STORAGE_UNAVAILABLE")
			}
			return
		}
		shared.JSON(w, 200, item)
	})
	shared.PostWorkItemArchive.Register(mux, func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			ProjectID string `json:"project_id"`
			Archived  *bool  `json:"archived"`
		}
		if !decodeRouteBody(w, r, &input) || !s.AuthorizeProject(w, r, input.ProjectID) {
			return
		}
		id := r.PathValue("id")
		if !shared.ValidID(id) || input.Archived == nil {
			shared.Error(w, 400, "INVALID_REQUEST")
			return
		}
		unlock := s.operations.Lock("work:" + id)
		defer unlock()
		item, err := repo.Work(r.Context(), input.ProjectID, id)
		if err != nil {
			workError(w, err)
			return
		}
		if !s.checkWorkController(w, r, item) {
			return
		}
		item, err = repo.SetWorkArchived(r.Context(), item, *input.Archived)
		if err != nil {
			workError(w, err)
			return
		}
		shared.JSON(w, 200, item)
	})
	shared.PostWorkItemCancel.Register(mux, func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			ProjectID string `json:"project_id"`
		}
		if !decodeRouteBody(w, r, &input) || !s.AuthorizeProject(w, r, input.ProjectID) {
			return
		}
		if !shared.ValidID(r.PathValue("id")) {
			shared.Error(w, 400, "INVALID_REQUEST")
			return
		}
		unlock := s.operations.Lock("work:" + r.PathValue("id"))
		defer unlock()
		if !s.authorizeWorkController(w, r, input.ProjectID, r.PathValue("id"), repo) {
			return
		}
		item, err := repo.CancelWork(r.Context(), input.ProjectID, r.PathValue("id"), s.now())
		if errors.Is(err, orchestration.ErrConflict) {
			shared.Error(w, 409, "WORK_STATE_CONFLICT")
			return
		}
		if err != nil {
			if errors.Is(err, store.ErrNotFound) {
				shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
			} else {
				shared.Error(w, 503, "STORAGE_UNAVAILABLE")
			}
			return
		}
		shared.JSON(w, 200, item)
	})

	shared.PostWorkItems.Register(mux, func(w http.ResponseWriter, r *http.Request) {
		var input workItemCreate
		if !decodeRouteBody(w, r, &input) {
			return
		}
		actor, _ := r.Context().Value(principalKey{}).(principal)
		item, created, err := s.createWorkItem(r.Context(), actor, input)
		if err != nil {
			writeWorkCreateError(w, err)
			return
		}
		shared.JSON(w, createStatus(created), item)
	})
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
	repo := orchestration.Repository{DB: s.Store.DB}
	if !shared.ValidWorkSelection(input.Provider, input.Model) || !shared.ValidReasoningEffort(input.Provider, input.ReasoningEffort) || !shared.ValidKey(input.Key) || !shared.ValidID(input.ProjectID) || (input.Presentation != "" && input.Presentation != "interactive-v1") {
		return shared.WorkItem{}, false, shared.CodedError{Status: http.StatusBadRequest, Code: "INVALID_REQUEST"}
	}
	unlock := s.operations.Lock("work-create:" + input.ProjectID + ":" + input.Key)
	defer unlock()
	if input.EmptyThread && (input.Instruction != nil || input.Path != "" || input.Digest != "") {
		return shared.WorkItem{}, false, orchestration.ErrInvalidWork
	}
	if input.Instruction != nil && (len(*input.Instruction) == 0 || len(*input.Instruction) > 65536 || input.Path != "" || input.Digest != "") {
		return shared.WorkItem{}, false, shared.CodedError{Status: http.StatusBadRequest, Code: "INVALID_REQUEST"}
	}
	// Validate operational references before allocating any private resources.
	if !input.EmptyThread && input.Instruction == nil && (!shared.ValidProjectFile(input.Path) || len(input.Digest) != 64 || input.Digest != strings.ToLower(input.Digest)) {
		return shared.WorkItem{}, false, shared.CodedError{Status: http.StatusBadRequest, Code: "INVALID_REQUEST"}
	}
	if !input.EmptyThread && input.Instruction == nil {
		if _, err := hex.DecodeString(input.Digest); err != nil {
			return shared.WorkItem{}, false, shared.CodedError{Status: http.StatusBadRequest, Code: "INVALID_REQUEST"}
		}
	}
	if !shared.ValidWorkKind(input.Kind) || len(input.ArtifactPaths) > 32 {
		return shared.WorkItem{}, false, shared.CodedError{Status: http.StatusBadRequest, Code: "INVALID_REQUEST"}
	}
	for _, p := range input.ArtifactPaths {
		if !shared.ValidProjectFile(p) {
			return shared.WorkItem{}, false, shared.CodedError{Status: http.StatusBadRequest, Code: "INVALID_REQUEST"}
		}
	}
	if input.WorkspaceID == "" && s.cfg.SharedWorkspaceID != "" {
		input.WorkspaceID = s.cfg.SharedWorkspaceID
	}
	if input.WorkspaceID != "" {
		ws, err := s.Store.Workspace(ctx, input.WorkspaceID)
		if err != nil || !s.workspaceInProject(ws, input.ProjectID) {
			return shared.WorkItem{}, false, shared.CodedError{Status: http.StatusNotFound, Code: "NOT_FOUND_OR_FORBIDDEN"}
		}
	}
	if len(input.ArtifactPaths) == 0 {
		input.ArtifactPaths = nil
	}
	fingerprintBody, _ := json.Marshal(input)
	fingerprint := sha256.Sum256(fingerprintBody)
	if err := repo.ClaimWorkRequest(ctx, input.ProjectID, input.Key, hex.EncodeToString(fingerprint[:])); err != nil {
		if errors.Is(err, orchestration.ErrConflict) {
			return shared.WorkItem{}, false, shared.CodedError{Status: http.StatusConflict, Code: "IDEMPOTENCY_CONFLICT"}
		}
		return shared.WorkItem{}, false, shared.CodedError{Status: http.StatusServiceUnavailable, Code: "STORAGE_UNAVAILABLE"}
	}

	if input.EmptyThread {
		item, err := repo.WorkByCreateKey(ctx, input.ProjectID, input.Key)
		if err == nil {
			return item, false, nil
		}
		if !errors.Is(err, store.ErrNotFound) {
			return shared.WorkItem{}, false, storageUnavailable
		}
	}
	if input.WorkspaceID == "" {
		hash := sha256.Sum256([]byte(input.ProjectID + "\x00" + input.Key))
		allocated, _, err := s.createWorkspace(ctx, actor, workspaceCreate{Project: input.ProjectID, Key: "work-" + hex.EncodeToString(hash[:]), AgentKind: "codex", TemplateID: "development-v1"})
		if err != nil {
			return shared.WorkItem{}, false, workWorkspaceCreateError{err}
		}
		input.WorkspaceID = allocated.ID
	}
	ws, err := s.Store.Workspace(ctx, input.WorkspaceID)
	if err != nil || !s.workspaceInProject(ws, input.ProjectID) {
		return shared.WorkItem{}, false, shared.CodedError{Status: http.StatusNotFound, Code: "NOT_FOUND_OR_FORBIDDEN"}
	}
	if input.Instruction != nil {
		hash := sha256.Sum256([]byte(input.ProjectID + "\x00" + input.Key))
		input.Path = "work-requests/" + hex.EncodeToString(hash[:]) + ".md"
		instruction := *input.Instruction
		if input.Presentation == "interactive-v1" {
			instruction = "Workbench presentation: interactive-v1.\n" + visualizationGuidance + "\n\nCurrent request:\n" + instruction
		}
		if len(instruction) > 65536 {
			return shared.WorkItem{}, false, shared.CodedError{Status: http.StatusBadRequest, Code: "INVALID_REQUEST"}
		}
		digest := sha256.Sum256([]byte(instruction))
		input.Digest = hex.EncodeToString(digest[:])
		release := s.operations.Lock(ws.ID)
		defer release()
		if err := s.start(ctx, &ws); err != nil {
			return shared.WorkItem{}, false, runtimeRequestError(err)
		}
		if err := s.publishConversationFile(ctx, ws.ID, input.Path, []byte(instruction)); err != nil {
			return shared.WorkItem{}, false, err
		}
	}
	item, created, err := repo.CreateWork(ctx, shared.WorkItem{ControllerID: actor.human.ID, Provider: input.Provider, Model: input.Model, ReasoningEffort: input.ReasoningEffort, ArtifactPaths: input.ArtifactPaths, ProjectID: input.ProjectID, WorkspaceID: input.WorkspaceID, SpecificationPath: input.Path, SpecificationDigest: input.Digest, Kind: input.Kind, CreatedAt: s.now()}, input.Key)
	if errors.Is(err, orchestration.ErrConflict) {
		return shared.WorkItem{}, false, shared.CodedError{Status: http.StatusConflict, Code: "IDEMPOTENCY_CONFLICT"}
	}
	if err != nil {
		if errors.Is(err, orchestration.ErrInvalidWork) {
			return shared.WorkItem{}, false, shared.CodedError{Status: http.StatusBadRequest, Code: "INVALID_REQUEST"}
		}
		return shared.WorkItem{}, false, shared.CodedError{Status: http.StatusServiceUnavailable, Code: "STORAGE_UNAVAILABLE"}
	}
	return item, created, nil
}

type workWorkspaceCreateError struct{ error }

func (e workWorkspaceCreateError) Unwrap() error { return e.error }

func writeWorkCreateError(w http.ResponseWriter, err error) {
	if _, ok := err.(workWorkspaceCreateError); ok {
		response := shared.ResolveHTTPError(err, storageUnavailable)
		w.WriteHeader(response.Status)
		_ = json.NewEncoder(w).Encode(shared.NewAPIError(response.Status, response.Code))
		return
	}
	writeRequestError(w, err)
}

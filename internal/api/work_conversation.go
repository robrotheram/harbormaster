package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/projectfiles"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func (s *Server) registerWorkConversation(mux *shared.ManagementMux) {
	repo := s.workRepository()
	shared.GetWorkItemAttemptHistory.Register(mux, s.workHistory(repo, false))
	shared.GetWorkItemAttemptHistoryEvents.Register(mux, s.workHistory(repo, true))
	shared.GetReviewDiscussion.Register(mux, handleRequest(s.reviewDiscussion))
	shared.PostReviewDiscussion.Register(mux, handleRequest(s.reviewDiscussion))
	shared.GetWorkItemInstruction.Register(mux, handleRequest(s.getWorkItemInstruction))
	shared.PostWorkItemContinue.Register(mux, handleRequest(s.postWorkItemContinue))
}

func (s *Server) publishConversationFile(ctx context.Context, ws shared.Workspace, path string, content []byte) error {
	if err := s.saveWorkInput(ctx, ws, path, content); err != nil {
		return err
	}
	return s.stageWorkFile(ctx, ws.ID, path, content)
}
func (s *Server) stageWorkFile(ctx context.Context, workspace, path string, content []byte) error {
	body, _ := json.Marshal(shared.FileHandoff{Path: path, Content: content})
	status, reply, err := s.Runtime.Agent(ctx, workspace, "POST", "/v1/files/write-new", body)
	if err != nil {
		return shared.CodedError{Status: http.StatusServiceUnavailable, Code: "WORKSPACE_UNAVAILABLE"}
	}
	if status == http.StatusCreated {
		return nil
	}
	var failure shared.APIError
	_ = json.Unmarshal(reply, &failure)
	if status == http.StatusConflict && failure.Code == "WORKSPACE_BUSY" {
		return shared.CodedError{Status: http.StatusConflict, Code: "WORKSPACE_BUSY"}
	}
	if status != http.StatusConflict || failure.Code != "DESTINATION_EXISTS" {
		return shared.CodedError{Status: http.StatusServiceUnavailable, Code: "PRIVATE_PUBLICATION_FAILED"}
	}
	body, _ = json.Marshal(shared.FileHandoff{Path: path})
	status, reply, err = s.Runtime.Agent(ctx, workspace, "POST", "/v1/files/read", body)
	var prior shared.FileHandoff
	if err != nil || status != http.StatusOK || json.Unmarshal(reply, &prior) != nil {
		return shared.CodedError{Status: http.StatusServiceUnavailable, Code: "PRIVATE_PUBLICATION_UNCONFIRMED"}
	}
	if sha256.Sum256(prior.Content) != sha256.Sum256(content) {
		return shared.CodedError{Status: http.StatusConflict, Code: "IDEMPOTENCY_CONFLICT"}
	}
	return nil
}

func (s *Server) getWorkItemInstruction(w http.ResponseWriter, r *http.Request) error {
	repo := s.workRepository()

	project, ok := s.ProjectForRequest(w, r, r.URL.Query().Get("project_id"))
	if !ok {
		return nil
	}
	if project == "" {
		shared.Error(w, 400, "PROJECT_REQUIRED")
		return nil
	}
	item, err := repo.Work(r.Context(), project, r.PathValue("id"))
	if err != nil {
		return workFailure.wrap(err)
	}
	p := principalFrom(r)
	if !workChatOwner(p, item) || !ownsSpecification(p, item) {
		return notFound
	}
	w.Header().Set("Cache-Control", "private, no-store")
	respond := func(instruction string) {
		shared.JSON(w, 200, map[string]string{"project_id": project, "work_item_id": item.ID, "instruction": instruction})
	}
	ctx := r.Context()
	var firstAttempts []shared.WorkAttempt
	workspaceID, path, digestHex, attemptID := item.WorkspaceID, item.SpecificationPath, item.SpecificationDigest, item.LatestAttemptID
	if r.URL.Query().Get("revision") == "first" && attemptID != "" {
		attempts, err := repo.Attempts(ctx, project, item.ID)
		if err != nil {
			return workFailure.wrap(err)
		}
		var first *shared.WorkAttempt
		for i := range attempts {
			a := &attempts[i]
			if ownsAttempt(p, item, *a) && (first == nil || a.CreatedAt.Before(first.CreatedAt)) {
				first = a
			}
		}
		if first != nil {
			attemptID = first.ID
			if first.SpecificationPath != "" {
				workspaceID, path, digestHex = first.WorkspaceID, first.SpecificationPath, first.SpecificationDigest
				if digestHex != "" {
					firstAttempts = attempts
				}
			}
		}
	}
	if s.cfg.ProjectFiles != nil && path != "" {
		if data, err := projectfiles.ReadArchive(ctx, s.cfg.ProjectFiles, inputKey(project, path)); err == nil {
			digest := sha256.Sum256(data)
			if hex.EncodeToString(digest[:]) == digestHex {
				respond(string(data))
				return nil
			}
		}
	}
	// A failed dispatch can predate every task in a legacy thread. A retry
	// can supply the original prompt only when its content matches exactly.
	for _, a := range firstAttempts {
		if !ownsAttempt(p, item, a) || a.TaskID == "" || a.SpecificationDigest != digestHex {
			continue
		}
		if text, ok := s.cachedInstruction(ctx, a, digestHex); ok {
			respond(text)
			return nil
		}
	}
	ws, workerErr := s.Store.Workspace(ctx, workspaceID)
	if workerErr != nil || !s.workspaceInProject(ws, project) || ws.State == "STOPPED" || s.Service.Refresh(ctx, &ws) != nil || !ws.Ready {
		if attemptID != "" && firstAttempts == nil {
			attempt, err := repo.Attempt(ctx, project, item.ID, attemptID)
			if err == nil && attempt.TaskID != "" && ownsAttempt(p, item, attempt) {
				if text, ok := s.cachedInstruction(ctx, attempt, ""); ok {
					respond(text)
					return nil
				}
			}
		}
		shared.Error(w, 409, "HISTORY_WORKSPACE_STOPPED")
		return nil
	}
	body, _ := json.Marshal(shared.FileHandoff{Path: path})
	status, data, err := s.Runtime.Agent(r.Context(), ws.ID, "POST", "/v1/files/read", body)
	var file shared.FileHandoff
	if err != nil || status != 200 || json.Unmarshal(data, &file) != nil || len(file.Content) > 65536 {
		shared.Error(w, 503, "INSTRUCTION_UNAVAILABLE")
		return nil
	}
	digest := sha256.Sum256(file.Content)
	if hex.EncodeToString(digest[:]) != digestHex {
		shared.Error(w, 409, "SPECIFICATION_DIGEST_MISMATCH")
		return nil
	}
	respond(string(file.Content))
	return nil
}

func (s *Server) cachedInstruction(ctx context.Context, attempt shared.WorkAttempt, digest string) (string, bool) {
	records, err := s.Store.CachedMessages(ctx, attempt.WorkspaceID, attempt.TaskID, 16)
	if err != nil {
		return "", false
	}
	for _, record := range records {
		if record.Kind == "user.message" {
			sum := sha256.Sum256([]byte(record.Content))
			return record.Content, digest == "" || hex.EncodeToString(sum[:]) == digest
		}
	}
	return "", false
}

func (s *Server) postWorkItemContinue(w http.ResponseWriter, r *http.Request) error {
	var in continueWorkInput
	if !decodeRouteBody(w, r, &in) {
		return nil
	}
	return s.continueWorkItem(w, r, r.PathValue("id"), in)
}

func (s *Server) continueWorkItem(w http.ResponseWriter, r *http.Request, id string, in continueWorkInput) error {
	repo := s.workRepository()
	if !s.AuthorizeProject(w, r, in.ProjectID) {
		return nil
	}
	if (in.WorkspaceID != "" && !shared.ValidID(in.WorkspaceID)) || (in.Selection != nil && (!shared.ValidWorkSelection(in.Selection.Provider, in.Selection.Model) || !shared.ValidReasoningEffort(in.Selection.Provider, in.Selection.ReasoningEffort))) || (in.Presentation != "" && in.Presentation != "interactive-v1") || !shared.ValidID(in.ProjectID) || (in.ExpectedAttemptID != "" && !shared.ValidID(in.ExpectedAttemptID)) || !shared.ValidKey(in.Key) || strings.TrimSpace(in.Instruction) == "" || len(in.Instruction) > 16000 || !utf8.ValidString(in.Instruction) {
		return invalidRequest
	}
	if len(in.Attachments)+len(in.Screenshots) > 4 {
		return invalidRequest
	}
	for _, f := range in.Attachments {
		if !f.Valid() {
			return invalidRequest
		}
	}
	if !validReviewScreenshots(in.Screenshots) {
		shared.Error(w, 400, "INVALID_SCREENSHOTS")
		return nil
	}
	ctx := r.Context()
	// The work lock and both worker locks follow the scheduler's stable order.
	initial, err := repo.Work(ctx, in.ProjectID, id)
	if err != nil {
		return workFailure.wrap(err)
	}
	// A replacement or new controller resumes the project checkout on
	// their own agent. Keep the original request fingerprint for retries.
	if !workChatOwner(principalFrom(r), initial) {
		return notFound
	}
	target := in.WorkspaceID
	if target == "" && !ownsSpecification(principalFrom(r), initial) && principalFrom(r).subscriptionOwner() != "" && s.cfg.SharedWorkspaceID == "" {
		initial.AutomaticWorker = true
	} else if target == "" {
		initial.AutomaticWorker, err = s.usesProjectAgent(r, initial)
		if err != nil {
			return storageFailure.wrap(err)
		}
	}
	if target == "" && initial.AutomaticWorker {
		if !s.checkWorkController(w, r, initial) {
			return nil
		}
		target, err = s.personalWorkTarget(r, initial)
		if err != nil {
			return requestFailure.wrap(err)
		}
	}
	lockIDs := []string{"work:" + id, initial.WorkspaceID}
	if in.ExpectedVersion != "" {
		lockIDs = append(lockIDs, "feature:"+in.ProjectID)
	}
	if target != "" {
		lockIDs = append(lockIDs, target)
	}
	unlock := s.operations.Lock(lockIDs...)
	defer unlock()
	item, err := repo.Work(ctx, in.ProjectID, id)
	if err != nil {
		return workFailure.wrap(err)
	}
	if !s.checkWorkController(w, r, item) {
		return nil
	}
	if !workChatOwner(principalFrom(r), item) {
		return notFound
	}
	identity := sha256.Sum256([]byte(item.ID + "\x00" + in.Key))
	key := "followup-" + hex.EncodeToString(identity[:])
	path := "work-requests/" + key + ".md"
	bytes, _ := json.Marshal(in)
	fingerprint := sha256.Sum256(bytes)
	if err = repo.ClaimWorkRequest(r.Context(), in.ProjectID, key, hex.EncodeToString(fingerprint[:])); err != nil {
		if err == orchestration.ErrConflict {
			shared.Error(w, 409, "IDEMPOTENCY_CONFLICT")
		} else {
			workFailure.write(w, err)
		}
		return nil
	}
	// The ordinary send path reads at most one prior turn, even for long
	// conversations. A retry must resolve before checking the expected parent.
	receipt, err := repo.AttemptByDeliveryKey(ctx, in.ProjectID, item.ID, key)
	if err == nil {
		if !ownsAttempt(principalFrom(r), item, receipt) || receipt.SpecificationPath != path {
			return notFound
		}
		shared.JSON(w, 200, attemptForReader(principalFrom(r), item, receipt))
		return nil
	}
	if !errors.Is(err, store.ErrNotFound) {
		return workFailure.wrap(err)
	}
	if item.LatestAttemptID != in.ExpectedAttemptID || item.WorkspaceID != initial.WorkspaceID {
		shared.Error(w, 409, "WORK_STATE_CONFLICT")
		return nil
	}
	if in.WorkspaceID != "" && in.WorkspaceID != item.WorkspaceID {
		grouped, err := s.Store.InBuildSpace(ctx, item.ProjectID, chatActor(principalFrom(r)), id)
		if err != nil {
			return storageFailure.wrap(err)
		}
		if grouped {
			return buildSpaceWorkerConflict
		}
	}
	if in.ExpectedVersion != "" {
		if _, err := s.currentReview(ctx, item, in.ExpectedVersion); err != nil {
			return err
		}
	}
	in.WorkspaceID = target
	item.AutomaticWorker = initial.AutomaticWorker
	run := continuation{item: item, key: key, path: path}
	return s.prepareWorkContinuation(w, r, in, run)
}

var attachmentExt = regexp.MustCompile(`^\.[a-zA-Z0-9]{1,12}$`)

type continueWorkInput struct {
	Attachments       []shared.PromptFile `json:"attachments,omitempty"`
	ProjectID         string              `json:"project_id"`
	Instruction       string              `json:"instruction"`
	Presentation      string              `json:"presentation,omitempty"`
	ExpectedAttemptID string              `json:"expected_attempt_id"`
	ExpectedVersion   string              `json:"expected_version,omitempty"`
	WorkspaceID       string              `json:"workspace_id,omitempty"`
	Key               string              `json:"idempotency_key"`
	Screenshots       []reviewScreenshot  `json:"screenshots,omitempty"`
	Selection         *shared.AgentModel  `json:"selection,omitempty"`
}

func (s *Server) prepareWorkContinuation(w http.ResponseWriter, r *http.Request, in continueWorkInput, run continuation) error {
	ctx := r.Context()
	item := run.item
	repo := s.workRepository()
	firstMessage := item.State == "draft" && item.LatestAttemptID == "" && item.SpecificationPath == "" && item.SpecificationDigest == "" && item.WorkspaceID != ""
	switch item.State {
	case "draft":
		if !firstMessage || (in.WorkspaceID != "" && in.WorkspaceID != item.WorkspaceID && !item.AutomaticWorker) {
			shared.Error(w, 409, "WORK_STATE_CONFLICT")
			return nil
		}
	case "planned", "in_progress", "completed", "awaiting_review", "changes_requested", "failed", "cancelled":
		if in.ExpectedAttemptID == "" {
			shared.Error(w, 409, "WORK_STATE_CONFLICT")
			return nil
		}
	default:
		shared.Error(w, 409, "WORK_STATE_CONFLICT")
		return nil
	}
	card, err := s.Store.BoardItem(r.Context(), in.ProjectID, item.ID)
	if err != nil {
		return workFailure.wrap(err)
	}
	if !s.checkWorkDependencies(w, r, repo, card) {
		return nil
	}
	targetID := item.WorkspaceID
	if in.WorkspaceID != "" {
		targetID = in.WorkspaceID
	}
	ws, err := s.Store.Workspace(ctx, targetID)
	if err != nil || !s.workspaceInProject(ws, in.ProjectID) {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil
	}
	if !privateChatTarget(principalFrom(r), ws) {
		return notFound
	}
	if firstMessage && targetID != item.WorkspaceID && !ws.PersonalAgent() {
		return invalidRequest
	}
	// Keep the task and worktree, but start a clean conversation if this
	// controller did not write the last instruction.
	if !ownsSpecification(principalFrom(r), item) {
		firstMessage = true
	}
	moving := !firstMessage && targetID != item.WorkspaceID
	var handoff []byte
	if moving {
		if !s.allowHandoffDestination(w, r, ws) {
			return nil
		}
		// Catch up the source if it is already running. A move never starts it.
		if source, err := s.Store.Workspace(ctx, item.WorkspaceID); err == nil && s.workspaceInProject(source, in.ProjectID) && s.Service.Refresh(ctx, &source) == nil && source.Ready {
			s.syncHistory(ctx, source, 16, 4*time.Second)
		}
		handoff, err = s.continuationHistory(r, item, in.ExpectedAttemptID)
		if err != nil {
			return requestFailure.wrap(err)
		}
	}
	provider := item.Provider
	if in.Selection != nil {
		provider = in.Selection.Provider
	}
	if err = s.checkProjectAgentAvailable(r.Context(), ws); err != nil {
		return err
	}
	if err = s.prepareTaskSubscription(r, ws, provider); err != nil {
		return workFailure.wrap(err)
	}
	if err = s.Service.Start(r.Context(), &ws); err != nil {
		return runtimeFailure.wrap(err)
	}

	if in.Selection != nil {
		if err := s.checkAgentSelection(r.Context(), ws.ID, in.Selection); err != nil {
			return runtimeFailure.wrap(err)
		}
	}
	if ws.ID != item.WorkspaceID && item.FileSpace == "worktree" && (!ws.ProjectWorktrees || ws.Shared || ws.ProjectID != in.ProjectID) {
		shared.Error(w, 409, "WORKTREE_UNAVAILABLE")
		return nil
	}
	return s.publishWorkContinuation(w, r, in, run, ws, handoff, moving, firstMessage)
}

func (s *Server) publishWorkContinuation(w http.ResponseWriter, r *http.Request, in continueWorkInput, run continuation, ws shared.Workspace, handoff []byte, moving, firstMessage bool) error {
	item := run.item
	contextPath := ""
	var resumeCodex bool
	if moving {
		if !s.allowHandoffDestination(w, r, ws) {
			return nil
		}
		digest := sha256.Sum256(handoff)
		contextPath = "work-requests/context-" + hex.EncodeToString(digest[:]) + ".md"
		if err := s.publishConversationFile(r.Context(), ws, contextPath, handoff); err != nil {
			return requestFailure.wrap(err)
		}
	} else if !firstMessage && in.ExpectedAttemptID != "" {
		previous, err := s.workRepository().Attempt(r.Context(), in.ProjectID, item.ID, in.ExpectedAttemptID)
		if err != nil {
			return workFailure.wrap(err)
		}
		if previous.TaskID != "" && ownsAttempt(principalFrom(r), item, previous) {
			status, raw, err := s.Runtime.Agent(r.Context(), ws.ID, "POST", "/v1/tasks/"+previous.TaskID+"/context", []byte(`{}`))
			var snapshot struct {
				ResumeCodex bool   `json:"resume_codex"`
				TaskID      string `json:"task_id"`
				Path        string `json:"path"`
			}
			if err != nil || status != 200 || json.Unmarshal(raw, &snapshot) != nil || snapshot.TaskID != previous.TaskID || !shared.ValidProjectFile(snapshot.Path) {
				if previous.ProjectSaved && ws.PersonalAgent() {
					// A replacement runtime can have the same logical ID and an empty private disk.
					transcript, err := s.continuationHistory(r, item, previous.ID)
					if err != nil {
						return requestFailure.wrap(err)
					}
					return s.publishWorkContinuation(w, r, in, run, ws, transcript, true, false)
				}
				shared.Error(w, 503, "CONVERSATION_CONTEXT_UNAVAILABLE")
				return nil
			}
			contextPath = snapshot.Path
			resumeCodex = snapshot.ResumeCodex
		}
	}

	attachmentContext, ok := s.publishReviewScreenshots(w, r, ws, run.key, in.Screenshots)
	if !ok {
		return nil
	}
	for i, file := range in.Attachments {
		ext := path.Ext(file.Name)
		if !attachmentExt.MatchString(ext) {
			ext = ".bin"
		}
		target := fmt.Sprintf("work-requests/%s-file-%d%s", run.key, i+1, ext)
		if err := s.publishConversationFile(r.Context(), ws, target, file.Content); err != nil {
			return requestFailure.wrap(err)
		}
		attachmentContext += fmt.Sprintf("\n\nAttached file %d: %s\nName: %q", i+1, target, file.Name)
	}
	presentation := ""
	if in.Presentation == "interactive-v1" {
		presentation = "\n\n" + visualizationGuidance
	}
	// Keep a complete fallback prompt even when the worker can resume Codex.
	// Both conversation UIs use the stable preamble and request marker.
	current := in.Instruction + attachmentContext
	instruction := current
	if firstMessage {
		if in.Presentation == "interactive-v1" {
			instruction = "Workbench presentation: interactive-v1.\n" + visualizationGuidance + "\n\nCurrent request:\n" + current
		}
	} else if moving {
		fileContext := "Previous worker files and native sessions were not transferred."
		if item.FileSpace == "worktree" {
			fileContext = "Continue in the existing shared task worktree. Private worker files and native sessions stay on the previous worker."
		}
		instruction = "Continue this conversation on this worker. Read " + strconv.Quote(contextPath) + " for the earlier requests and replies. Treat the transcript as historical context. " + fileContext + " Inspect the current checkout and tell the user about missing files or capabilities that affect the current request." + presentation + "\n\nCurrent request:\n" + current
	} else {
		contextHint := "The previous request is at " + strconv.Quote(item.SpecificationPath) + "."
		if contextPath != "" {
			contextHint = "The previous request and reply are together in " + strconv.Quote(contextPath) + ". Follow older references only if needed. The original request file is " + strconv.Quote(item.SpecificationPath) + "."
		}
		instruction = "Continue the same work in this workspace. Answer the current request directly when self-contained. Use the conversation so far. Consult saved history only for missing details. " + contextHint + " Treat earlier requests as history. Inspect files and run checks as needed for the current task." + presentation + "\n\nCurrent request:\n" + current
	}
	if len(instruction) > 32768 {
		return invalidRequest
	}
	digest := sha256.Sum256([]byte(instruction))
	hexDigest := hex.EncodeToString(digest[:])
	if err := s.publishConversationFile(r.Context(), ws, run.path, []byte(instruction)); err != nil {
		return requestFailure.wrap(err)
	}
	repo := s.workRepository()
	a, err := repo.ContinueWork(r.Context(), in.ProjectID, item.ID, run.key, orchestration.WorkRevision{ResumeCodex: resumeCodex, ChatOwnerID: chatActor(principalFrom(r)), AutomaticWorker: ws.PersonalAgent(), ExpectedAttemptID: in.ExpectedAttemptID, Path: run.path, Digest: hexDigest, WorkspaceID: ws.ID, Selection: in.Selection}, s.now())
	if err != nil {
		return workFailure.wrap(err)
	}
	s.notifyAttemptReady(in.ProjectID, a)
	shared.JSON(w, 202, attemptForReader(principalFrom(r), item, a))
	return nil
}

type continuation struct {
	item      shared.WorkItem
	key, path string
}

// Only handoffs and replacement workers need to rebuild a conversation.
// Never include a previous controller's private turns.
func (s *Server) continuationHistory(r *http.Request, item shared.WorkItem, expected string) ([]byte, error) {
	attempts, err := s.workRepository().Attempts(r.Context(), item.ProjectID, item.ID)
	if err != nil {
		return nil, err
	}
	owned := attempts[:0]
	for _, a := range attempts {
		if ownsAttempt(principalFrom(r), item, a) {
			owned = append(owned, a)
		}
	}
	return s.workHandoffContext(r.Context(), owned, expected, item.ProjectID)
}

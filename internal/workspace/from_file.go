package workspace

import (
	"agent-workbench/internal/workspace/taskstore"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"unicode/utf8"

	"agent-workbench/internal/shared"
)

func (m *Manager) submitFile(w http.ResponseWriter, r *http.Request) {
	var input struct {
		ResumeTaskID    string            `json:"resume_task_id,omitempty"`
		Targets         map[string]string `json:"checkout_targets,omitempty"`
		WorkItemID      string            `json:"work_item_id,omitempty"`
		WorkKind        string            `json:"work_kind,omitempty"`
		Digest          string            `json:"specification_digest"`
		Path            string            `json:"instruction_path"`
		Model           string            `json:"model,omitempty"`
		ReasoningEffort string            `json:"reasoning_effort,omitempty"`
		Provider        string            `json:"provider"`
		Key             string            `json:"idempotency_key"`
	}
	if !shared.Decode(w, r, &input, 8192) {
		return
	}
	if input.ResumeTaskID != "" && (!shared.ValidID(input.ResumeTaskID) || !strings.HasPrefix(input.ResumeTaskID, "task_") || !strings.HasPrefix(input.Key, "work:attempt_") || input.Digest == "") {
		shared.Error(w, 400, "INVALID_REQUEST")
		return
	}
	if input.WorkKind != "" && !shared.ValidWorkKind(input.WorkKind) || !shared.ValidReasoningEffort(input.Provider, input.ReasoningEffort) || (input.Model != "" && !shared.ValidWorkSelection(input.Provider, input.Model)) || !shared.ValidProjectFile(input.Path) || !shared.ValidKey(input.Key) || (input.Provider != "" && input.Provider != "codex" && input.Provider != "claude") {
		shared.Error(w, 400, "INVALID_REQUEST")
		return
	}
	if !shared.ValidReviewTargets(input.Targets) || len(input.Targets) > 0 && input.WorkItemID == "" || input.WorkItemID != "" && (!shared.ValidID(input.WorkItemID) || !strings.HasPrefix(input.WorkItemID, "work_")) {
		shared.Error(w, 400, "WORKTREE_UNAVAILABLE")
		return
	}
	if input.Digest != "" {
		b, e := hex.DecodeString(input.Digest)
		if e != nil || len(b) != 32 || hex.EncodeToString(b) != input.Digest {
			shared.Error(w, 400, "INVALID_SPECIFICATION_DIGEST")
			return
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if input.Provider == "" {
		input.Provider = m.cfg.DefaultProvider
	}
	receiptPath := input.Path
	if input.WorkItemID != "" {
		receiptPath += "\x00" + input.WorkItemID
	}
	if len(input.Targets) > 0 {
		b, _ := json.Marshal(input.Targets)
		receiptPath += "\x00" + string(b)
	}
	if input.ResumeTaskID != "" {
		receiptPath += "\x00resume:" + input.ResumeTaskID
	}
	task, err := m.tasks.FileAcceptance(r.Context(), input.Key, receiptPath, input.Provider, input.Digest, input.Model, input.ReasoningEffort)
	if errors.Is(err, taskstore.ErrConflict) {
		shared.Error(w, 409, "IDEMPOTENCY_CONFLICT")
		return
	}
	if err == nil {
		shared.JSON(w, 200, task)
		return
	}
	if err != sql.ErrNoRows {
		shared.Error(w, 503, "STORAGE_UNAVAILABLE")
		return
	}
	if input.WorkItemID != "" && m.project == nil {
		shared.Error(w, 409, "WORKTREE_UNAVAILABLE")
		return
	}
	// Resolve receipts before checking activity: recovery of this task's lost
	// acknowledgement must succeed while that same task is still executing.
	activity := m.workActivityLocked()
	if !activity.Known || activity.ActiveRuns > 0 || activity.BackgroundJobs > 0 {
		shared.Error(w, 409, "WORKSPACE_BUSY")
		return
	}
	f, err := openReviewFile(m.root, input.Path)
	if err != nil {
		shared.Error(w, 404, "INSTRUCTION_FILE_UNAVAILABLE")
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > 64<<10 {
		shared.Error(w, 400, "INVALID_INSTRUCTION_FILE")
		return
	}
	b, err := io.ReadAll(io.LimitReader(f, (64<<10)+1))
	if err != nil || len(b) == 0 || len(b) > 64<<10 || !utf8.Valid(b) {
		shared.Error(w, 400, "INVALID_INSTRUCTION_FILE")
		return
	}
	sum := sha256.Sum256(b)
	if input.Digest != "" && hex.EncodeToString(sum[:]) != input.Digest {
		shared.Error(w, 409, "SPECIFICATION_DIGEST_MISMATCH")
		return
	}
	task, status, err := m.submitLocked(submit{ResumeTaskID: input.ResumeTaskID, Targets: input.Targets, WorkItemID: input.WorkItemID, WorkKind: input.WorkKind, Instruction: string(b), Key: input.Key, Provider: input.Provider, Model: input.Model, ReasoningEffort: input.ReasoningEffort, SourcePath: receiptPath, SpecificationDigest: input.Digest})
	if err != nil {
		shared.WriteHTTPError(w, err, shared.CodedError{Status: status, Code: err.Error()})
		return
	}
	shared.JSON(w, status, task)
}

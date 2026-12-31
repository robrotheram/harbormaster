package shared

import (
	"strings"
	"time"
	"unicode/utf8"
)

// FirstPrompt submits a text-only first turn with its own retry identity.
// It never becomes part of the draft fingerprint or work metadata.
type FirstPrompt struct {
	Instruction string `json:"instruction"`
	Key         string `json:"idempotency_key"`
}

func (p FirstPrompt) Valid() bool {
	return ValidKey(p.Key) && len(p.Instruction) <= 16000 && strings.TrimSpace(p.Instruction) != "" && utf8.ValidString(p.Instruction)
}

type ControlHandoff struct {
	From  string    `json:"from"`
	To    string    `json:"to"`
	Actor string    `json:"actor"`
	At    time.Time `json:"at"`
}

const (
	WorkKindDataScience = "data-science"
	WorkKindDesktop     = "desktop"
)

func ValidWorkKind(kind string) bool {
	switch kind {
	case "software", "research", "digest", WorkKindDataScience, WorkKindDesktop:
		return true
	default:
		return false
	}
}

// WorktreeApproval records a human decision on the exact candidate and its
// target branches. Only a subsequent controller action can mark it integrated.
type WorktreeApproval struct {
	Repositories []WorktreeRepository `json:"repositories,omitempty"`
	Attempt      string               `json:"attempt"`
	Version      string               `json:"version"`
	Reviewer     string               `json:"reviewer"`
	At           time.Time            `json:"at"`
	Note         string               `json:"note,omitempty"`
	IntegratedAt *time.Time           `json:"integrated_at,omitempty"`
	IntegratedBy string               `json:"integrated_by,omitempty"`
}

// ProviderIntegration identifies a verified external delivery, independent of
// local code approval and local branch publication.
type ProviderIntegration struct {
	Attempt   string    `json:"attempt"`
	FeatureID string    `json:"feature_id"`
	At        time.Time `json:"at"`
	Actor     string    `json:"actor"`
}

// WorkItem contains operational references only. The digest identifies the immutable specification.
type WorkItem struct {
	ProviderIntegration *ProviderIntegration `json:"provider_integration,omitempty"`
	ChatOwnerID         string               `json:"chat_owner_id,omitempty"`
	ChatAccess          string               `json:"chat_access,omitempty"`
	Approval            *WorktreeApproval    `json:"approval,omitempty"`
	AutomaticWorker     bool                 `json:"automatic_worker,omitempty"`
	FileSpace           string               `json:"file_space,omitempty"`
	Archived            bool                 `json:"archived,omitempty"`
	ControllerID        string               `json:"controller_id,omitempty"`
	ReviewerID          string               `json:"reviewer_id,omitempty"`
	ControlHistory      []ControlHandoff     `json:"control_history,omitempty"`
	Provider            string               `json:"provider,omitempty"`
	Model               string               `json:"model,omitempty"`
	ReasoningEffort     string               `json:"reasoning_effort,omitempty"`
	ArtifactPaths       []string             `json:"artifact_paths,omitempty"`
	LatestAttemptID     string               `json:"latest_attempt_id,omitempty"`
	ID                  string               `json:"id"`
	ProjectID           string               `json:"project_id"`
	WorkspaceID         string               `json:"workspace_id"`
	SpecificationPath   string               `json:"specification_path"`
	SpecificationDigest string               `json:"specification_digest"`
	Kind                string               `json:"kind"`
	Profile             string               `json:"workspace_profile,omitempty"`
	State               string               `json:"state"`
	CreatedAt           time.Time            `json:"created_at"`
	UpdatedAt           time.Time            `json:"updated_at"`
}

// WorkspaceProfile controls workspace tools and future dispatches. Kind remains
// the original task type for feature membership and create retries.
func (item WorkItem) WorkspaceProfile() string {
	if item.Profile != "" {
		return item.Profile
	}
	return item.Kind
}

func ValidWorkspaceProfile(kind string) bool {
	return kind == "software" || kind == WorkKindDesktop || kind == WorkKindDataScience
}

// WorkAttempt stores execution and review metadata; artifact bytes remain in the workspace.
type WorkAttempt struct {
	CheckoutTargets     map[string]string  `json:"checkout_targets,omitempty"`
	ChatOwnerID         string             `json:"chat_owner_id,omitempty"`
	ChatAccess          string             `json:"chat_access,omitempty"`
	Approvals           []WorktreeApproval `json:"approvals,omitempty"`
	ProjectSaved        bool               `json:"project_saved,omitempty"`
	FileSpace           string             `json:"file_space,omitempty"`
	ReviewFeedback      string             `json:"review_feedback,omitempty"`
	ReviewedBy          string             `json:"reviewed_by,omitempty"`
	Provider            string             `json:"provider,omitempty"`
	Model               string             `json:"model,omitempty"`
	ReasoningEffort     string             `json:"reasoning_effort,omitempty"`
	SelectionRecorded   bool               `json:"selection_recorded,omitempty"`
	SpecificationPath   string             `json:"specification_path,omitempty"`
	SpecificationDigest string             `json:"specification_digest,omitempty"`
	ResumeTaskID        string             `json:"resume_task_id,omitempty"`
	ParentAttemptID     string             `json:"parent_attempt_id,omitempty"`
	ReviewState         string             `json:"review_state,omitempty"`
	DispatchStarted     bool               `json:"dispatch_started,omitempty"`
	ID                  string             `json:"id"`
	WorkItemID          string             `json:"work_item_id"`
	WorkspaceID         string             `json:"workspace_id"`
	TaskID              string             `json:"task_id"`
	State               string             `json:"state"`
	ErrorCode           string             `json:"error_code"`
	Artifacts           []WorkArtifact     `json:"artifacts"`
	CreatedAt           time.Time          `json:"created_at"`
	UpdatedAt           time.Time          `json:"updated_at"`
}
type WorkArtifact struct {
	ID          string    `json:"id"`
	SourcePath  string    `json:"source_path,omitempty"`
	CreatedAt   time.Time `json:"created_at,omitempty"`
	ContentURL  string    `json:"content_url"`
	SHA256      string    `json:"sha256,omitempty"`
	SizeBytes   int64     `json:"size_bytes,omitempty"`
	ContentType string    `json:"content_type,omitempty"`
}

func (w WorkItem) CheckoutEndpoint(endpoint string) string {
	if w.FileSpace == "worktree" {
		return "/v1/worktrees/" + w.ID + endpoint[len("/v1"):]
	}
	return endpoint
}

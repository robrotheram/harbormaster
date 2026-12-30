package shared

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"
)

// JSON escaping can expand a UTF-8 byte into six bytes (for example "\u003c").
// Leave space for the path and other fields, and enforce the decoded size too.
const WorktreeEditLimit = 1 << 20
const RepositoryQueryWireLimit = 6*WorktreeEditLimit + 8192
const ProjectBrowseWireLimit = RepositoryQueryWireLimit + 32768

type WorktreeReviewRequest struct {
	Targets  map[string]string `json:"targets,omitempty"`
	FileSide string            `json:"file_side,omitempty"`
	Attempt  string            `json:"attempt,omitempty"`
	Action   string            `json:"action"`
	Version  string            `json:"version,omitempty"`
	Message  string            `json:"message"`
	Path     string            `json:"path,omitempty"`
}

// An explicitly empty replacement is valid. A missing message must never
// accidentally truncate a file. Reject invalid UTF-8 before JSON substitutes
// replacement characters in the text.
func (r *WorktreeReviewRequest) UnmarshalJSON(raw []byte) error {
	type request WorktreeReviewRequest
	var in struct {
		request
		Message *string `json:"message"`
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if err := d.Decode(&in); err != nil {
		return err
	}
	if WorktreeReviewRequest(in.request).FileMutation() && (!utf8.Valid(raw) || (in.Action != "delete" && in.Message == nil)) {
		return errors.New("invalid file mutation")
	}
	*r = WorktreeReviewRequest(in.request)
	if in.Message != nil {
		r.Message = *in.Message
	}
	return nil
}

func (r WorktreeReviewRequest) FileMutation() bool {
	return r.Action == "create" || r.Action == "edit" || r.Action == "delete"
}

// ThreadMerge reviews or applies changes across the entire thread checkout.
func (r WorktreeReviewRequest) ThreadMerge() bool {
	switch r.Action {
	case "approve", "integrate", "approval-preview", "security-scan", "complete-clean", "merge-all":
		return true
	}
	return false
}

func (r WorktreeReviewRequest) UsesReviewTargets() bool {
	return r.ThreadMerge() || r.Action == "discard-preview" || r.Action == "discard"
}

func (r WorktreeReviewRequest) Valid() bool {
	if r.Targets != nil && (!r.UsesReviewTargets() || !ValidReviewTargets(r.Targets)) {
		return false
	}
	if r.FileSide != "" && (r.Action != "approval-preview" || r.Path == "" || (r.FileSide != "before" && r.FileSide != "after")) {
		return false
	}
	if r.Version != "" {
		b, err := hex.DecodeString(r.Version)
		if err != nil || len(b) != 32 {
			return false
		}
	}
	if r.Action == "approve" || r.Action == "integrate" || r.Action == "complete-clean" {
		return ValidID(r.Attempt) && r.Version != "" && r.Path == "" && len(r.Message) <= 2048 && !strings.ContainsRune(r.Message, 0)
	}
	if r.FileMutation() {
		if !ValidID(r.Attempt) || !ValidProjectFile(r.Path) || !utf8.ValidString(r.Path) || strings.Contains("/"+r.Path+"/", "/work-requests/") {
			return false
		}
		// Create requires absence. Edit and delete require the exact prior bytes.
		if (r.Action == "create") != (r.Version == "") || r.Version != strings.ToLower(r.Version) {
			return false
		}
		if r.Action == "delete" {
			return r.Message == ""
		}
		return len(r.Message) <= WorktreeEditLimit && utf8.ValidString(r.Message) && !strings.ContainsRune(r.Message, 0)
	}
	if r.Action == "discard" || r.Action == "merge-complete" {
		return ValidID(r.Attempt) && r.Version != "" && r.Path == "" && r.Message == ""
	}
	if r.Attempt != "" {
		return false
	}
	switch r.Action {
	case "discard-preview":
		return r.Message == "" && r.Path == "" && r.Version == ""
	case "security-scan":
		return r.Message == "" && r.Path == "" && r.Version != "" && r.Version == strings.ToLower(r.Version)
	case "status", "approval-preview":
		return r.Message == "" && (r.Path == "" && r.Version == "" || r.Version != "" && ValidProjectFile(r.Path))
	case "commit", "merge-all":
		return r.Version != "" && r.Path == "" && len(r.Message) <= 2048 && !strings.ContainsRune(r.Message, 0)
	case "merge":
		return r.Version != "" && r.Message == "" && r.Path == ""
	}
	return false
}

type WorktreeReviewFile struct {
	Repo        string `json:"repo,omitempty"`
	Added       *int   `json:"added,omitempty"`
	Deleted     *int   `json:"deleted,omitempty"`
	Path        string `json:"path"`
	Status      string `json:"status"`
	Fingerprint string `json:"fingerprint,omitempty"`
}

// WorktreeRepository identifies one member of a candidate. The tree includes
// uncommitted work. ExpectedHead and IntegratedHead describe the last attempt
// to publish it while Target reports the Main commit at inspection time.
type WorktreeRepository struct {
	Branch         string `json:"branch,omitempty"`
	Name           string `json:"name"`
	Head           string `json:"head"`
	Target         string `json:"target"`
	Tree           string `json:"tree"`
	Pending        bool   `json:"pending"`
	ExpectedHead   string `json:"expected_head,omitempty"`
	IntegratedHead string `json:"integrated_head,omitempty"`
}

type WorktreeReview struct {
	Security     *ReviewSecurity      `json:"security,omitempty"`
	Repositories []WorktreeRepository `json:"repositories,omitempty"`
	File         *FileHandoff         `json:"file,omitempty"`
	Conflicts    []string             `json:"conflicts,omitempty"`
	Version      string               `json:"version"`
	Files        []WorktreeReviewFile `json:"files,omitempty"`
	Uncommitted  bool                 `json:"uncommitted,omitempty"`
	CommitsAhead int                  `json:"commits_ahead,omitempty"`
	Patch        string               `json:"patch,omitempty"`
	Truncated    bool                 `json:"truncated,omitempty"`
}

type RepositoryQuery struct {
	Candidate  *FeatureCandidateQuery `json:"candidate,omitempty"`
	Review     *WorktreeReviewRequest `json:"review,omitempty"`
	Compare    bool                   `json:"compare,omitempty"`
	Branch     string                 `json:"branch,omitempty"`
	Files      bool                   `json:"files,omitempty"`
	Repository string                 `json:"repository,omitempty"`
	Commit     string                 `json:"commit,omitempty"`
	Path       string                 `json:"path,omitempty"`
	Offset     int                    `json:"offset,omitempty"`
	Remote     *string                `json:"remote,omitempty"`
}

func (q RepositoryQuery) Valid() bool {
	if q.Candidate != nil {
		return q.Candidate.Valid() && q.Review == nil && q.Repository == "" && !q.Compare && !q.Files && q.Branch == "" && q.Commit == "" && q.Offset == 0 && q.Path == "" && q.Remote == nil
	}
	if q.Repository != "" && !ValidProjectRepositories([]ProjectRepository{{Name: q.Repository}}) {
		return false
	}
	if q.Review != nil {
		if q.Repository != "" && (q.Review.UsesReviewTargets() || q.Review.FileMutation()) {
			return false
		}
		return q.Review.Valid() && q.Branch == "" && !q.Files && !q.Compare && q.Commit == "" && q.Offset == 0 && q.Remote == nil && q.Path == ""
	}
	if q.Compare {
		return !q.Files && q.Remote == nil && q.Commit == "" && q.Path == "" && q.Offset == 0 && (len(q.Branch) <= 255 && !strings.ContainsAny(q.Branch, " ~^:?*[\\\r\n\t\x00") && !strings.Contains(q.Branch, "..") && !strings.Contains(q.Branch, "@{"))
	}
	if q.Branch != "" {
		return false
	}
	if q.Files {
		return q.Remote == nil && q.Commit == "" && q.Path == "" && q.Offset == 0
	}
	if q.Remote != nil {
		return q.Path == "" && q.Commit == "" && q.Offset == 0 && ValidRepositoryRemote(*q.Remote)
	}
	if q.Offset < 0 || q.Offset > 100000 {
		return false
	}
	if q.Commit == "" {
		return q.Path == ""
	}
	_, err := hex.DecodeString(q.Commit)
	return (len(q.Commit) == 40 || len(q.Commit) == 64) && err == nil && q.Offset == 0 && (q.Path == "" || ValidProjectFile(q.Path) && q.Path != "work-requests" && !strings.HasPrefix(q.Path, "work-requests/"))
}

type RepositoryCommit struct {
	Parents []string `json:"parents"`
	ID      string   `json:"id"`
	Subject string   `json:"subject"`
	Author  string   `json:"author"`
	Date    string   `json:"date"`
}
type RepositoryView struct {
	Review     *WorktreeReview    `json:"review,omitempty"`
	CheckedAt  string             `json:"checked_at,omitempty"`
	RemoteHead string             `json:"remote_head,omitempty"`
	Commits    []RepositoryCommit `json:"commits,omitempty"`
	More       bool               `json:"more,omitempty"`
	Paths      []string           `json:"paths,omitempty"`
	Patch      string             `json:"patch,omitempty"`
	Truncated  bool               `json:"truncated,omitempty"`
	Remote     string             `json:"remote,omitempty"`
	Tracking   string             `json:"tracking,omitempty"`
	Ahead      int                `json:"ahead,omitempty"`
	Behind     int                `json:"behind,omitempty"`
}

// ProjectBrowseRequest is used only on the authenticated controller channel.
type ProjectBrowseRequest struct {
	Repositories []ProjectRepository `json:"repositories,omitempty"`
	Checkout     string              `json:"checkout"`
	Action       string              `json:"action"`
	Path         string              `json:"path,omitempty"`
	Query        RepositoryQuery     `json:"query,omitempty"`
}

func (b ProjectBrowseRequest) ReadOnly() bool {
	if b.Action != "repository" {
		return true
	}
	if b.Query.Remote != nil {
		return false
	}
	return b.Query.Review == nil || b.Query.Review.Action == "status" || b.Query.Review.Action == "security-scan" || b.Query.Review.Action == "approval-preview" || b.Query.Review.Action == "discard-preview"
}

func (b ProjectBrowseRequest) Valid() bool {
	if !ValidProjectRepositories(b.Repositories) || !ValidID(b.Checkout) || b.Checkout != "main" && !strings.HasPrefix(b.Checkout, "work_") {
		return false
	}
	switch b.Action {
	case "list":
		return b.Path == ""
	case "inspect":
		return ValidProjectFile(b.Path)
	case "repository":
		return b.Query.Valid() && (b.Query.Review == nil || b.Checkout != "main") && (b.Query.Remote == nil || b.Checkout == "main")
	}
	return false
}

// ReviewReaderRequest limits the network reader to scans and the revision
// metadata needed to verify them. It cannot return patches or file bodies.
func (b ProjectBrowseRequest) ReviewReaderRequest() bool {
	r := b.Query.Review
	return b.Action == "repository" && b.Path == "" && b.Valid() && r != nil &&
		r.Path == "" && (r.Action == "security-scan" || r.Action == "approval-preview")
}

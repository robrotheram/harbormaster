package shared

import (
	"encoding/hex"
	"strings"
)

type RepositoryQuery struct {
	Compare    bool    `json:"compare,omitempty"`
	Branch     string  `json:"branch,omitempty"`
	Files      bool    `json:"files,omitempty"`
	Repository string  `json:"repository,omitempty"`
	Commit     string  `json:"commit,omitempty"`
	Path       string  `json:"path,omitempty"`
	Offset     int     `json:"offset,omitempty"`
	Remote     *string `json:"remote,omitempty"`
}

func (q RepositoryQuery) Valid() bool {
	if q.Repository != "" && !ValidProjectRepositories([]ProjectRepository{{Name: q.Repository}}) {
		return false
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
		return b.Query.Valid() && (b.Query.Remote == nil || b.Checkout == "main")
	}
	return false
}

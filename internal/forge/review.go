package forge

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"agent-workbench/internal/shared"
)

type Branch struct {
	Name   string `json:"name"`
	Commit string `json:"commit"`
}

type Check struct {
	Name   string `json:"name"`
	State  string `json:"state"`
	Commit string `json:"commit"`
	URL    string `json:"url,omitempty"`
}

// Review is a provider snapshot. CI summarizes the observed source checks.
// It conveys neither approval nor permission to merge.
type Review struct {
	Provider    string  `json:"provider"`
	Number      int     `json:"number"`
	Title       string  `json:"title"`
	URL         string  `json:"url"`
	State       string  `json:"state"`
	Draft       bool    `json:"draft"`
	Source      Branch  `json:"source"`
	Target      Branch  `json:"target"`
	MergeCommit string  `json:"merge_commit,omitempty"`
	CI          string  `json:"ci"`
	Checks      []Check `json:"checks"`
}

// Remote branch names can include dotted versions such as release/2.5.
func validRemoteBranch(name string) bool {
	if name == "" || len(name) > 255 || strings.HasPrefix(name, "-") || strings.HasSuffix(name, ".") ||
		strings.Contains(name, "..") || strings.Contains(name, "@{") || strings.ContainsAny(name, " ~^:?*[\\") {
		return false
	}
	for _, r := range name {
		if r < 32 || r == 127 {
			return false
		}
	}
	for part := range strings.SplitSeq(name, "/") {
		if part == "" || strings.HasPrefix(part, ".") || strings.HasSuffix(part, ".lock") {
			return false
		}
	}
	return true
}

// Branch resolves an explicit branch on the connected repository.
func (c Client) Branch(ctx context.Context, repository, name string) (Branch, error) {
	if !ValidRepository(c.Host.Provider, repository) || !validRemoteBranch(name) {
		return Branch{}, shared.CodedError{Status: 400, Code: "INVALID_REQUEST"}
	}
	commit, err := c.resolveCommit(ctx, c.repositoryPath(repository), name)
	if err != nil {
		return Branch{}, err
	}
	return Branch{Name: name, Commit: commit.SHA}, nil
}

// Build browser links from the configured installation. A request or status
// author can control fields such as details_url, target_url and web_url.
func (c Client) repositoryURL(repository string) string {
	base, err := url.Parse(strings.TrimRight(c.Host.APIURL, "/"))
	if err != nil || base.Scheme != "https" || base.Hostname() == "" || base.User != nil ||
		base.RawQuery != "" || base.ForceQuery || base.Fragment != "" || !ValidRepository(c.Host.Provider, repository) {
		return ""
	}
	switch c.Host.Provider {
	case "github":
		if strings.EqualFold(base.Host, "api.github.com") {
			base.Host = "github.com"
		}
		base.Path = strings.TrimSuffix(base.Path, "/api/v3")
	case "gitlab":
		base.Path = strings.TrimSuffix(base.Path, "/api/v4")
	default:
		return ""
	}
	return base.JoinPath(repository).String()
}

// ReviewURL remains available when the connection has lost read access.
func (c Client) ReviewURL(repository string, number int) string {
	base := c.repositoryURL(repository)
	if base == "" || number < 1 {
		return ""
	}
	if c.Host.Provider == "github" {
		return fmt.Sprintf("%s/pull/%d", base, number)
	}
	return fmt.Sprintf("%s/-/merge_requests/%d", base, number)
}

type pipeline struct {
	ID        int64  `json:"id"`
	ProjectID int64  `json:"project_id"`
	SHA       string `json:"sha"`
	Status    string `json:"status"`
}

type pullBranch struct {
	Ref string `json:"ref"`
	SHA string `json:"sha"`
}

func (c Client) Review(ctx context.Context, repository string, number int) (Review, error) {
	link := c.ReviewURL(repository, number)
	if link == "" {
		return Review{}, shared.CodedError{Status: 400, Code: "INVALID_REQUEST"}
	}
	var raw struct {
		Title       string `json:"title"`
		State       string `json:"state"`
		Draft       bool   `json:"draft"`
		MergeCommit string `json:"merge_commit_sha"`

		// GitHub
		Number int        `json:"number"`
		Merged bool       `json:"merged"`
		Head   pullBranch `json:"head"`
		Base   pullBranch `json:"base"`

		// GitLab
		IID          int       `json:"iid"`
		ProjectID    int64     `json:"project_id"`
		SHA          string    `json:"sha"`
		SourceBranch string    `json:"source_branch"`
		TargetBranch string    `json:"target_branch"`
		SquashCommit string    `json:"squash_commit_sha"`
		HeadPipeline *pipeline `json:"head_pipeline"`
		Pipeline     *pipeline `json:"pipeline"`
	}
	path := fmt.Sprintf("/repos/%s/pulls/%d", repository, number)
	if c.Host.Provider == "gitlab" {
		path = fmt.Sprintf("/projects/%s/merge_requests/%d", url.PathEscape(repository), number)
	}
	if err := c.call(ctx, http.MethodGet, path, nil, &raw); err != nil {
		return Review{}, err
	}
	r := Review{Provider: c.Host.Provider, URL: link, Title: raw.Title, State: raw.State, Draft: raw.Draft, Checks: []Check{}}
	invalid := shared.CodedError{Status: 502, Code: "FORGE_RESPONSE_INVALID"}
	if r.Provider == "github" {
		r.Number = raw.Number
		r.Source = Branch{Name: raw.Head.Ref, Commit: raw.Head.SHA}
		r.Target = Branch{Name: raw.Base.Ref, Commit: raw.Base.SHA}
		if !objectID.MatchString(r.Target.Commit) || (r.State != "open" && r.State != "closed") {
			return Review{}, invalid
		}
		// Before merge, GitHub returns a temporary test merge SHA in the same field.
		if raw.Merged {
			r.State, r.MergeCommit = "merged", raw.MergeCommit
		}
	} else {
		r.Number = raw.IID
		r.Source = Branch{Name: raw.SourceBranch, Commit: raw.SHA}
		r.Target.Name = raw.TargetBranch
		switch r.State {
		case "opened":
			r.State = "open"
		case "merged":
			r.MergeCommit = raw.MergeCommit
			if r.MergeCommit == "" {
				r.MergeCommit = raw.SquashCommit
			}
		case "closed":
		default:
			return Review{}, invalid
		}
	}
	if r.Number != number || !validRemoteBranch(r.Source.Name) || !validRemoteBranch(r.Target.Name) ||
		!objectID.MatchString(r.Source.Commit) || (r.MergeCommit != "" && !objectID.MatchString(r.MergeCommit)) {
		return Review{}, invalid
	}

	complete := true
	if r.Provider == "github" {
		complete = c.githubChecks(ctx, repository, &r)
	} else {
		// diff_refs.base_sha is the common ancestor. Resolve the actual target
		// separately and leave its commit unknown if the branch is inaccessible.
		if branch, err := c.Branch(ctx, repository, r.Target.Name); err == nil {
			r.Target = branch
		}
		p := raw.HeadPipeline
		if p == nil {
			p = raw.Pipeline
		}
		if p != nil && objectID.MatchString(p.SHA) {
			check := Check{Name: "GitLab pipeline", Commit: p.SHA, State: checkState(p.Status)}
			if p.ID > 0 && (p.ProjectID == 0 || p.ProjectID == raw.ProjectID) {
				check.URL = fmt.Sprintf("%s/-/pipelines/%d", c.repositoryURL(repository), p.ID)
			}
			r.Checks = append(r.Checks, check)
		}
	}
	r.CI = sourceCI(r.Source.Commit, r.Checks, complete)
	return r, nil
}

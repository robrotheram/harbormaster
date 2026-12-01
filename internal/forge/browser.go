package forge

import (
	"context"
	"encoding/base64"
	"errors"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"

	"agent-workbench/internal/shared"
)

const browsePageSize = 100

var objectID = regexp.MustCompile(`^[a-f0-9]{40}([a-f0-9]{24})?$`)

func ValidBrowsePath(value string) bool {
	return len(value) <= 1024 && strings.Count(value, "/") < 12 &&
		(value == "" || (path.Clean(value) == value && value != "." && value != ".." &&
			!strings.HasPrefix(value, "/") && !strings.HasPrefix(value, "../") &&
			!strings.ContainsAny(value, "\x00\r\n\\")))
}

type GitEntry struct {
	Name string `json:"name"`
	Kind string `json:"kind"`
	Size int    `json:"size,omitempty"`
	id   string
}

type GitDirectory struct {
	Commit string     `json:"commit"`
	Items  []GitEntry `json:"items"`
	More   bool       `json:"more"`
}

type gitCommit struct {
	SHA    string `json:"sha"`
	ID     string `json:"id"`
	Commit struct {
		Tree struct {
			SHA string `json:"sha"`
		} `json:"tree"`
	} `json:"commit"`
}

func (c Client) repositoryPath(repository string) string {
	if c.Host.Provider == "github" {
		return "/repos/" + repository
	}
	return "/projects/" + url.PathEscape(repository) + "/repository"
}

func (c Client) Browse(ctx context.Context, repository, branch, folder, expected string, page int) (GitDirectory, error) {
	if !ValidRepository(c.Host.Provider, repository) || !ValidBrowsePath(folder) || page < 1 || page > 1000 {
		return GitDirectory{}, shared.CodedError{Status: 400, Code: "INVALID_REQUEST"}
	}
	base := c.repositoryPath(repository)
	commit, err := c.resolveCommit(ctx, base, branch)
	if err != nil {
		return GitDirectory{}, err
	}
	if expected != "" && expected != commit.SHA {
		return GitDirectory{}, shared.CodedError{Status: 409, Code: "GIT_BRANCH_CHANGED"}
	}
	var items []GitEntry
	var more bool
	if c.Host.Provider == "github" {
		items, err = c.githubDirectory(ctx, base, commit.Commit.Tree.SHA, folder)
		start := min(len(items), (page-1)*browsePageSize)
		end := min(len(items), start+browsePageSize)
		more = end < len(items)
		items = items[start:end]
	} else {
		query := url.Values{"ref": {commit.SHA}, "path": {folder}, "page": {strconv.Itoa(page)}, "per_page": {strconv.Itoa(browsePageSize)}}
		var entries []gitEntry
		err = c.call(ctx, http.MethodGet, base+"/tree?"+query.Encode(), nil, &entries)
		items = normalizeEntries(entries)
		more = len(entries) == browsePageSize
	}
	if items == nil {
		items = []GitEntry{}
	}
	return GitDirectory{Commit: commit.SHA, Items: items, More: more}, err
}

func (c Client) resolveCommit(ctx context.Context, base, branch string) (gitCommit, error) {
	var commit gitCommit
	if len(branch) > 255 || strings.ContainsAny(branch, "\x00\r\n\\") || branch == "." || branch == ".." {
		return commit, shared.CodedError{Status: 400, Code: "INVALID_REQUEST"}
	}
	if branch == "" {
		var commits []gitCommit
		if err := c.call(ctx, http.MethodGet, base+"/commits?per_page=1", nil, &commits); err != nil {
			var upstream shared.CodedError
			if c.Host.Provider == "github" && errors.As(err, &upstream) && upstream.Code == "FORGE_HTTP_409" {
				return commit, shared.CodedError{Status: 404, Code: "GIT_EMPTY_REPOSITORY"}
			}
			return commit, err
		}
		if len(commits) == 0 {
			return commit, shared.CodedError{Status: 404, Code: "GIT_EMPTY_REPOSITORY"}
		}
		commit = commits[0]
	} else {
		var result struct {
			Commit gitCommit `json:"commit"`
		}
		if err := c.call(ctx, http.MethodGet, base+"/branches/"+url.PathEscape(branch), nil, &result); err != nil {
			return commit, err
		}
		commit = result.Commit
	}
	if c.Host.Provider == "gitlab" {
		commit.SHA = commit.ID
	}
	if !objectID.MatchString(commit.SHA) {
		return commit, shared.CodedError{Status: 502, Code: "FORGE_RESPONSE_INVALID"}
	}
	return commit, nil
}

type gitEntry struct {
	Name string `json:"name"`
	Path string `json:"path"`
	Mode string `json:"mode"`
	SHA  string `json:"sha"`
	ID   string `json:"id"`
	Size int    `json:"size"`
}

func normalizeEntries(raw []gitEntry) []GitEntry {
	entries := make([]GitEntry, 0, len(raw))
	for _, entry := range raw {
		name := entry.Name
		if name == "" {
			name = entry.Path
		}
		if name == "" || strings.Contains(name, "/") || !ValidBrowsePath(name) {
			continue
		}
		id := entry.SHA
		if id == "" {
			id = entry.ID
		}
		kind := "other"
		switch entry.Mode {
		case "040000":
			kind = "folder"
		case "100644", "100755":
			kind = "file"
		case "120000":
			kind = "symlink"
		case "160000":
			kind = "submodule"
		}
		entries = append(entries, GitEntry{Name: name, Kind: kind, Size: entry.Size, id: id})
	}
	return entries
}

func (c Client) githubDirectory(ctx context.Context, base, tree, folder string) ([]GitEntry, error) {
	for {
		if !objectID.MatchString(tree) {
			return nil, shared.CodedError{Status: 502, Code: "FORGE_RESPONSE_INVALID"}
		}
		var result struct {
			Entries   []gitEntry `json:"tree"`
			Truncated bool       `json:"truncated"`
		}
		if err := c.call(ctx, http.MethodGet, base+"/git/trees/"+tree, nil, &result); err != nil {
			return nil, err
		}
		if result.Truncated {
			return nil, shared.CodedError{Status: 502, Code: "FORGE_RESPONSE_TOO_LARGE"}
		}
		entries := normalizeEntries(result.Entries)
		if folder == "" {
			return entries, nil
		}
		name, rest, _ := strings.Cut(folder, "/")
		tree = ""
		for _, e := range entries {
			if e.Name == name && e.Kind == "folder" {
				tree = e.id
				break
			}
		}
		if tree == "" {
			return nil, shared.CodedError{Status: 404, Code: "GIT_PATH_NOT_FOUND"}
		}
		folder = rest
	}
}

func (c Client) BrowseFile(ctx context.Context, repository, branch, folder, expected, name string, page int) ([]byte, error) {
	directory, err := c.Browse(ctx, repository, branch, folder, expected, page)
	if err != nil {
		return nil, err
	}
	for _, entry := range directory.Items {
		if entry.Name != name || entry.Kind != "file" || !objectID.MatchString(entry.id) {
			continue
		}
		if entry.Size > shared.FileReviewLimit {
			return nil, shared.CodedError{Status: 413, Code: "GIT_FILE_TOO_LARGE"}
		}
		base := c.repositoryPath(repository)
		if c.Host.Provider == "github" {
			base += "/git"
		}
		var blob struct {
			Content, Encoding string
			Size              int
		}
		if err := c.callWithLimit(ctx, http.MethodGet, base+"/blobs/"+entry.id, nil, &blob, shared.FileReviewWireLimit); err != nil {
			return nil, err
		}
		if blob.Size > shared.FileReviewLimit {
			return nil, shared.CodedError{Status: 413, Code: "GIT_FILE_TOO_LARGE"}
		}
		data, err := base64.StdEncoding.DecodeString(blob.Content)
		if err != nil || blob.Encoding != "base64" || len(data) != blob.Size {
			return nil, shared.CodedError{Status: 502, Code: "FORGE_RESPONSE_INVALID"}
		}
		return data, nil
	}
	return nil, shared.CodedError{Status: 404, Code: "GIT_PATH_NOT_FOUND"}
}

package shared

import (
	"net/url"
	"regexp"
	"strings"
)

// ProjectRepository describes a Git working copy on the shared project volume.
type ProjectRepository struct {
	Name   string `json:"name"`
	Remote string `json:"remote,omitempty"`
}

var repositoryName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$`)

func ValidRepositoryRemote(raw string) bool {
	if raw == "" {
		return true
	}
	u, err := url.Parse(raw)
	return len(raw) <= 1024 && err == nil && u.Scheme == "https" && u.Hostname() != "" && u.Path != "" && u.User == nil && u.RawQuery == "" && u.Fragment == "" && !strings.ContainsAny(raw, "\r\n\t \\")
}

func ValidProjectRepositories(items []ProjectRepository) bool {
	if len(items) > 16 {
		return false
	}
	seen := map[string]bool{}
	for _, r := range items {
		key := strings.ToLower(r.Name)
		if !repositoryName.MatchString(r.Name) || !ValidProjectFile(r.Name) || key == "work-requests" || seen[key] || !ValidRepositoryRemote(r.Remote) {
			return false
		}
		seen[key] = true
	}
	return true
}

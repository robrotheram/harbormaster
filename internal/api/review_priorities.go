package api

import (
	"net/http"
	"slices"
	"strings"
	"unicode"

	"agent-workbench/internal/shared"
)

func (s *Server) setReviewPriorities(w http.ResponseWriter, r *http.Request) error {
	id := r.PathValue("id")
	if !s.projectAdmin(w, r, id) {
		return nil
	}
	var in struct {
		Rules    []shared.ReviewPriority `json:"rules"`
		Previous []shared.ReviewPriority `json:"previous"`
	}
	if !decodeRouteBody(w, r, &in) {
		return nil
	}
	if in.Previous == nil || in.Rules == nil || len(in.Rules) > 33 {
		return invalidRequest
	}
	s.createMu.Lock()
	defer s.createMu.Unlock()
	project, err := s.Store.Project(r.Context(), id)
	if err != nil {
		return notFound
	}
	if !slices.Equal(in.Previous, project.ReviewPriorities) {
		return featureError("REVIEW_PRIORITIES_CHANGED")
	}
	repos := map[string]bool{"": len(project.Repositories) != 1}
	for _, repo := range project.Repositories {
		repos[repo.Name] = true
	}
	seen := map[[2]string]bool{}
	hasRoot := false
	for _, rule := range in.Rules {
		if rule.Priority < 3 || rule.Priority > 5 {
			return invalidRequest
		}
		// The project minimum is independent of the 32 repository paths.
		if rule.Repo == "" && rule.Path == "." {
			if hasRoot {
				return invalidRequest
			}
			hasRoot = true
			continue
		}
		path := strings.TrimSuffix(rule.Path, "/")
		key := [2]string{rule.Repo, path}
		if !repos[rule.Repo] || !shared.ValidProjectFile(path) || strings.TrimSpace(path) != path ||
			strings.ContainsAny(path, "*?[]") || strings.IndexFunc(path, unicode.IsControl) >= 0 ||
			strings.Contains("/"+path+"/", "/work-requests/") || seen[key] {
			return invalidRequest
		}
		seen[key] = true
	}
	if len(seen) > 32 {
		return invalidRequest
	}
	project.ReviewPriorities = in.Rules
	if err := s.Store.SaveProjectMetadata(r.Context(), project); err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, project)
	return nil
}

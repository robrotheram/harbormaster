package shared

import (
	"regexp"
	"strings"
)

// Only ordinary local branches can be integration destinations. The empty
// repository name is the project root. Task branches belong to the worker.
var reviewBranch = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_./-]{0,199}$`)

func ValidReviewTargets(targets map[string]string) bool {
	if len(targets) > 17 {
		return false
	}
	for repo, name := range targets {
		if repo != "" && !ValidProjectRepositories([]ProjectRepository{{Name: repo}}) {
			return false
		}
		if !reviewBranch.MatchString(name) || name == "HEAD" || strings.HasPrefix(name, "task/") || strings.HasPrefix(name, "refs/") || strings.Contains(name, "..") {
			return false
		}
		for _, part := range strings.Split(name, "/") {
			if part == "" || part[0] == '.' || strings.HasSuffix(part, ".") || strings.HasSuffix(part, ".lock") {
				return false
			}
		}
	}
	return true
}

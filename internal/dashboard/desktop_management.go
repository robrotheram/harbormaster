package dashboard

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"

	"agent-workbench/internal/shared"
)

// desktopManagement limits the management routes included in Harbor sign-in.
// Keep credentials, consoles and arbitrary file access out.
func desktopManagement(r *http.Request, origin string) bool {
	path, ok := strings.CutPrefix(r.URL.Path, "/ui-api/")
	if !ok || r.URL.EscapedPath() != r.URL.Path || r.URL.ForceQuery {
		return false
	}
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return false
	}
	for _, values := range q {
		if len(values) != 1 {
			return false
		}
	}
	p := strings.Split(path, "/")
	if len(p) > 1 && !shared.ValidID(p[1]) {
		return false
	}
	// These reads use the same project and owner checks as the browser.
	// The two POSTs inspect one path or request a bounded data preview.
	if len(q) == 1 && shared.ValidID(q.Get("project_id")) {
		get := r.Method == http.MethodGet && r.ContentLength == 0
		post := r.Method == http.MethodPost && desktopPostHeaders(r, origin, "application/json")
		if len(p) == 3 && p[0] == "work-items" && strings.HasPrefix(p[1], "work_") && p[2] == "files" {
			var file struct {
				Path string `json:"path"`
			}
			return get || post && desktopBody(r, &file) && shared.ValidProjectFile(file.Path) && !strings.Contains("/"+file.Path+"/", "/work-requests/")
		}
		if len(p) >= 4 && p[0] == "workspaces" && p[2] == "analysis" && p[3] == "artifacts" {
			if get {
				return len(p) == 4 || len(p) == 5 && shared.ValidID(p[4])
			}
			var data *struct {
				Limit int `json:"limit,omitempty"`
			}
			return post && len(p) == 6 && shared.ValidID(p[4]) && p[5] == "data" && desktopBody(r, &data) && data != nil && data.Limit >= 0 && data.Limit <= 50
		}
	}
	if r.Method == http.MethodGet && r.ContentLength == 0 {
		switch {
		case len(p) == 5 && p[0] == "work-items" && shared.ValidID(p[3]):
			return len(q) == 1 && shared.ValidID(q.Get("project_id")) &&
				(p[2] == "attempts" && p[4] == "changes" || p[2] == "artifacts" && p[4] == "content")
		case path == "workspaces":
			return len(q) == 2 && q.Get("templates") == "1" && shared.ValidID(q.Get("project_id"))
		case path == "connection-profiles",
			len(p) == 3 && p[0] == "workspaces" && p[2] == "start-readiness",
			len(p) == 3 && p[0] == "projects" && p[2] == "build-spaces":
			return r.URL.RawQuery == ""
		}
	} else if r.Method == http.MethodPost {
		if len(p) == 5 && p[0] == "projects" && p[2] == "analysis" && p[3] == "datasets" && p[4] == "upload" {
			// Leave the body untouched for the interactive proxy's bounded stream.
			return desktopPostHeaders(r, origin, "application/octet-stream") &&
				len(q) == 2 && q.Get("project_id") == p[1] && shared.AnalysisFilename(q.Get("name")) &&
				r.ContentLength > 0 && r.ContentLength <= shared.AnalysisUploadLimit
		}
		if !desktopPostHeaders(r, origin, "application/json") {
			return false
		}
		if r.URL.RawQuery == "" {
			switch {
			case len(p) == 5 && p[0] == "projects" && p[2] == "checkouts" && p[4] == "repository":
				// The repository endpoint multiplexes reads, edits and decisions.
				// Permit only the overview and a patch pinned to that revision.
				var query struct {
					Review struct {
						Action  string `json:"action"`
						Version string `json:"version,omitempty"`
						Path    string `json:"path,omitempty"`
					} `json:"review"`
				}
				if !shared.ValidID(p[3]) || !strings.HasPrefix(p[3], "work_") || !desktopBody(r, &query) {
					return false
				}
				v := query.Review
				return v.Action == "approval-preview" && (shared.WorktreeReviewRequest{Action: v.Action, Version: v.Version, Path: v.Path}).Valid()
			case len(p) == 3 && p[0] == "work-items" && p[2] == "profile":
				var change struct {
					Project  string `json:"project_id"`
					Profile  string `json:"profile"`
					Previous string `json:"expected_profile"`
					Attempt  string `json:"expected_attempt_id"`
				}
				return desktopBody(r, &change) && shared.ValidID(change.Project) && shared.ValidWorkspaceProfile(change.Profile) && shared.ValidWorkspaceProfile(change.Previous) && (change.Attempt == "" || shared.ValidID(change.Attempt))
			case p[0] == "workspaces":
				return desktopWorkerChange(r, p)
			case len(p) == 3 && p[0] == "projects" && p[2] == "build-spaces":
				var space struct {
					ID   string `json:"id"`
					Name string `json:"name,omitempty"`
					Work string `json:"work,omitempty"`
				}
				return desktopBody(r, &space) && shared.ValidID(space.ID) &&
					(space.Work == "" || shared.ValidID(space.Work)) && (space.Work != "" || strings.TrimSpace(space.Name) != "")
			}
		}
	} else {
		return false
	}
	if len(p) < 4 || p[0] != "projects" || p[2] != "analysis" || q.Get("project_id") != p[1] {
		return false
	}
	q.Del("project_id")
	return desktopDataset(r, p[3:], q)
}

func desktopWorkerChange(r *http.Request, p []string) bool {
	if len(p) == 1 {
		var create struct {
			Project  string   `json:"project_id"`
			Name     string   `json:"name"`
			Agent    string   `json:"agent_kind"`
			Template string   `json:"template_id,omitempty"`
			Profile  string   `json:"connection_profile_id,omitempty"`
			Profiles []string `json:"connection_profile_ids,omitempty"`
			Parent   string   `json:"parent_id,omitempty"`
			Branch   string   `json:"branch,omitempty"`
			Key      string   `json:"idempotency_key"`
		}
		return desktopBody(r, &create) && shared.ValidID(create.Project) && shared.ValidKey(create.Key)
	}
	if len(p) != 3 {
		return false
	}
	switch p[2] {
	case "stop", "update":
		var action struct {
			Key string `json:"idempotency_key"`
		}
		return desktopBody(r, &action) && shared.ValidKey(action.Key)
	case "update-preference":
		var preference struct {
			Enabled *bool `json:"enabled"`
		}
		return desktopBody(r, &preference) && preference.Enabled != nil
	case "delete":
		var confirmation struct {
			ID string `json:"confirm_id"`
		}
		return desktopBody(r, &confirmation) && confirmation.ID == p[1]
	case "settings":
		var settings struct {
			Idle        *int                     `json:"idle_timeout_minutes"`
			Profile     string                   `json:"connection_profile_id,omitempty"`
			Profiles    []string                 `json:"connection_profile_ids,omitempty"`
			Connections *shared.ConnectionPolicy `json:"connections,omitempty"`
		}
		return desktopBody(r, &settings) && settings.Idle != nil
	}
	return false
}

func desktopDataset(r *http.Request, p []string, q url.Values) bool {
	if len(p) == 1 && p[0] == "sources" && r.Method == http.MethodGet {
		return len(q) == 0 || len(q) == 1 && shared.ValidID(q.Get("edit"))
	}
	if len(q) != 0 {
		return false
	}
	if len(p) == 1 && p[0] == "import" && r.Method == http.MethodPost {
		var request struct {
			Source string               `json:"source"`
			Bucket *shared.PublicBucket `json:"bucket,omitempty"`
			Target *struct {
				SQL    string          `json:"sql,omitempty"`
				Key    string          `json:"key,omitempty"`
				Index  string          `json:"index,omitempty"`
				Fields []string        `json:"fields,omitempty"`
				Query  json.RawMessage `json:"query,omitempty"`
			} `json:"target,omitempty"`
		}
		return desktopBody(r, &request) && shared.ValidID(request.Source) && (request.Target == nil || request.Bucket == nil)
	}
	if p[0] != "datasets" {
		return false
	}
	if len(p) == 1 {
		return r.Method == http.MethodGet
	}
	if len(p) != 3 || !shared.ValidID(p[1]) {
		return false
	}
	if r.Method == http.MethodGet {
		return p[2] == "schema"
	}
	switch p[2] {
	case "delete":
		var empty *struct{}
		return desktopBody(r, &empty) && empty != nil
	case "preview":
		var preview *struct {
			Limit   int      `json:"limit,omitempty"`
			Cursor  string   `json:"cursor,omitempty"`
			Columns []string `json:"columns,omitempty"`
			Sort    []struct {
				Field     string `json:"field"`
				Direction string `json:"direction"`
			} `json:"sort,omitempty"`
			Filters []struct {
				Field string          `json:"field"`
				Op    string          `json:"op"`
				Value json.RawMessage `json:"value,omitempty"`
			} `json:"filters,omitempty"`
		}
		return desktopBody(r, &preview) && preview != nil
	}
	return false
}

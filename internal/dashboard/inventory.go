package dashboard

import (
	"net/http"
	"net/url"
	"strings"
	"time"

	"agent-workbench/internal/shared"
)

// This only selects a representation after authentication. In particular,
// requesting the reader format must never confer dataset access.
func inventoryRead(r *http.Request) bool {
	if path, ok := strings.CutPrefix(r.URL.Path, "/ui-api/projects/"); ok && r.Method == http.MethodGet && r.URL.RawQuery == "" && r.URL.Path == r.URL.EscapedPath() {
		project, tail, ok := strings.Cut(path, "/")
		return ok && shared.ValidID(project) && tail == "build-spaces"
	}
	q, err := url.ParseQuery(r.URL.RawQuery)
	project := q.Get("project_id")
	return err == nil && r.Method == http.MethodGet && len(q) == 1 && len(q["project_id"]) == 1 &&
		shared.ValidID(project) && r.URL.EscapedPath() == r.URL.Path &&
		(r.URL.Path == "/ui-api/workspaces" || r.URL.Path == "/ui-api/projects/"+project+"/analysis/datasets")
}

// Only inventory metadata can be stored by the reader. No setup secrets,
// worker files, data rows, connection credentials or source definitions.
type readerWorkspace struct {
	ID           string                     `json:"id"`
	Project      string                     `json:"project_id"`
	Name         string                     `json:"name"`
	Agent        string                     `json:"agent_kind"`
	ProjectAgent bool                       `json:"project_agent"`
	Shared       bool                       `json:"shared"`
	Preview      *struct{}                  `json:"retained_preview,omitempty"`
	State        string                     `json:"state"`
	Branch       string                     `json:"branch"`
	Template     string                     `json:"template_id"`
	Runtime      string                     `json:"runtime_type"`
	Reason       string                     `json:"startup_reason"`
	Runs         int                        `json:"active_runs"`
	Jobs         int                        `json:"background_jobs"`
	Ready        bool                       `json:"ready"`
	CPU          float64                    `json:"cpu_limit"`
	MemoryLimit  int64                      `json:"memory_limit_bytes"`
	Memory       *int64                     `json:"memory_bytes"`
	Timeout      *int                       `json:"idle_timeout_minutes"`
	Mode         string                     `json:"connection_mode"`
	Profile      string                     `json:"connection_profile_id"`
	Profiles     []string                   `json:"connection_profile_ids"`
	Connections  *shared.ConnectionPolicy   `json:"connections,omitempty"`
	Image        *shared.WorkerImageVersion `json:"worker_image,omitempty"`
	AutoUpdate   bool                       `json:"auto_update_image"`
	Updated      time.Time                  `json:"updated_at"`
}

type readerDataset struct {
	ID     string               `json:"dataset_id"`
	Name   string               `json:"name"`
	Format string               `json:"format"`
	Bucket *shared.PublicBucket `json:"s3,omitempty"`
	Size   int64                `json:"size_bytes"`
	SHA256 string               `json:"sha256"`
}

type readerSpace struct {
	ID   string   `json:"id"`
	Name string   `json:"name"`
	Work []string `json:"work_ids"`
}

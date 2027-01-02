package shared

// ReviewPriority sets the minimum attention level for a repository path.
// An empty Repo and Path "." cover the whole project, including nested repositories.
type ReviewPriority struct {
	Repo     string `json:"repo"`
	Path     string `json:"path"`
	Priority int    `json:"priority"`
}

// ReviewSecurity contains only normalized evidence. Do not forward raw scanner
// output, diagnostic logs or matched bytes across the worker boundary.
type ReviewSecurity struct {
	Status   string          `json:"status"`
	Findings []ReviewFinding `json:"findings,omitempty"`
	Skipped  []string        `json:"skipped,omitempty"`
	Verified []string        `json:"verified,omitempty"`
	Scanner  string          `json:"scanner,omitempty"`
	Base     string          `json:"base,omitempty"`
}

type ReviewFinding struct {
	ID       string `json:"id"`
	Severity string `json:"severity"`
	Change   string `json:"change"`
	Type     string `json:"type"`
	Name     string `json:"name"`
	Rule     string `json:"rule"`
	Version  string `json:"version,omitempty"`
	Repo     string `json:"repo"`
	Path     string `json:"path,omitempty"`
	Line     int    `json:"line,omitempty"`
	Fix      string `json:"fix,omitempty"`
	Returned bool   `json:"returned,omitempty"`
}

package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"time"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

const reviewScanTTL = 10 * time.Minute

type reviewScanKey struct{ project, work string }

type reviewScan struct {
	attempt, version, inputs string
	started                  time.Time
	cancel                   context.CancelFunc
	report                   shared.ReviewSecurity
	// Keep only the identifiers needed to recognize a reintroduced finding.
	previous *fixedFindings
}

type fixedFindings struct {
	scanner, base, version string
	ids                    map[string]bool
}

type reviewScanCache struct {
	mu      sync.Mutex
	entries map[reviewScanKey]*reviewScan
	slots   chan struct{}
	active  int
}

type reviewScanResult struct {
	Version string `json:"version"`
	shared.ReviewSecurity
}

func (s *Server) scanInput(ctx context.Context, item shared.WorkItem, version string) (shared.ProjectBrowseRequest, error) {
	meta, err := s.Store.Project(ctx, item.ProjectID)
	if err != nil {
		return shared.ProjectBrowseRequest{}, notFound
	}
	f, err := s.Store.WorkFeature(ctx, item.ProjectID, item.ID)
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		return shared.ProjectBrowseRequest{}, storageFailure.wrap(err)
	}
	in := shared.ProjectBrowseRequest{
		Action: "repository", Checkout: item.ID, Repositories: meta.Repositories,
		Query: shared.RepositoryQuery{Review: &shared.WorktreeReviewRequest{
			Action: "security-scan", Version: version, Targets: f.Targets,
		}},
	}
	if !in.Valid() {
		return in, invalidRequest
	}
	return in, nil
}

func (s *Server) reviewSecurity(w http.ResponseWriter, r *http.Request) error {
	if _, ok := s.projectHumanActor(w, r); !ok {
		return nil
	}
	var body struct {
		Attempt string `json:"attempt"`
		Version string `json:"version"`
		Refresh bool   `json:"refresh"`
	}
	if !decodeRouteBody(w, r, &body) {
		return nil
	}
	key := reviewScanKey{r.PathValue("id"), r.PathValue("checkout")}
	if s.cfg.SharedWorkspaceID != "" || !shared.ValidID(key.work) || key.work == "main" || !shared.ValidID(body.Attempt) {
		return invalidRequest
	}
	// Serialize competing tabs for this task only. Never let a poll for an
	// older revision cancel the current scan or evict discussion evidence.
	unlock := s.operations.Lock("review-scan:" + key.work)
	defer unlock()
	item, err := s.workRepository().Work(r.Context(), key.project, key.work)
	if err != nil {
		return workFailure.wrap(err)
	}
	if item.FileSpace != "worktree" || item.LatestAttemptID != body.Attempt || shared.Active(item.State) || item.State == "dispatching" || item.State == "blocked" {
		return featureError("WORK_STATE_CONFLICT")
	}
	in, err := s.scanInput(r.Context(), item, body.Version)
	if err != nil {
		return err
	}
	if s.reviewScans.replacing(key, body.Version) {
		if _, err := s.currentReview(r.Context(), item, body.Version); err != nil {
			return err
		}
	}
	report := s.reviewScans.request(key, body.Attempt, in, body.Refresh, s.runReviewScan)
	shared.JSON(w, 200, reviewScanResult{body.Version, report})
	return nil
}

func (c *reviewScanCache) replacing(key reviewScanKey, version string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry := c.entries[key]
	// An unavailable scan has no findings to protect. Requiring a successful
	// preview from a missing reader would misreport every later revision as stale.
	return entry != nil && entry.version != version && entry.report.Status != "unavailable"
}

// Authorize every poll before touching the cache. No worker, project or work
// lock is held while Trivy runs, even if the requesting browser disconnects.
func (c *reviewScanCache) request(key reviewScanKey, attempt string, in shared.ProjectBrowseRequest, refresh bool, run func(context.Context, string, shared.ProjectBrowseRequest) shared.ReviewSecurity) shared.ReviewSecurity {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.entries == nil {
		c.entries = make(map[reviewScanKey]*reviewScan)
		// Reserve reader capacity for ordinary file and approval requests.
		c.slots = make(chan struct{}, 2)
	}
	data, _ := json.Marshal(in)
	old := c.entries[key]
	if old != nil && old.attempt == attempt && old.inputs == string(data) {
		if old.cancel != nil || (!refresh && time.Since(old.started) < reviewScanTTL) {
			return old.report
		}
	}
	if c.active >= 12 {
		return shared.ReviewSecurity{Status: "unavailable", Skipped: []string{"Scan capacity is busy. Retry shortly."}}
	}
	if old == nil && len(c.entries) >= 64 {
		var oldest reviewScanKey
		for k, entry := range c.entries {
			if entry.cancel == nil && (c.entries[oldest] == nil || entry.started.Before(c.entries[oldest].started)) {
				oldest = k
			}
		}
		delete(c.entries, oldest)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	scan := &reviewScan{attempt: attempt, version: in.Query.Review.Version, inputs: string(data), started: time.Now(), cancel: cancel, report: shared.ReviewSecurity{Status: "running"}}
	if old != nil {
		if old.cancel != nil {
			old.cancel()
		}
		scan.previous = old.previous
		if old.version != scan.version && old.report.Status == "complete" {
			prev := &fixedFindings{scanner: old.report.Scanner, base: old.report.Base, version: old.version, ids: map[string]bool{}}
			for _, finding := range old.report.Findings {
				if finding.Change == "Fixed" {
					prev.ids[finding.ID] = true
				}
			}
			scan.previous = prev
		}
	}
	c.entries[key] = scan
	c.active++
	go func() {
		defer cancel()
		result := shared.ReviewSecurity{Status: "unavailable", Skipped: []string{"The scan timed out. Retry shortly."}}
		select {
		case c.slots <- struct{}{}:
			if ctx.Err() == nil {
				result = run(ctx, key.project, in)
			}
			<-c.slots
		case <-ctx.Done():
		}
		c.mu.Lock()
		defer c.mu.Unlock()
		c.active--
		if c.entries[key] != scan {
			return
		}
		prev := scan.previous
		for i, f := range result.Findings {
			result.Findings[i].Returned = prev != nil && prev.version != scan.version && prev.scanner != "" && prev.base != "" &&
				prev.scanner == result.Scanner && prev.base == result.Base && result.Status == "complete" &&
				f.Change == "Existing" && prev.ids[f.ID]
		}
		scan.report, scan.cancel = result, nil
	}()
	return scan.report
}

func (s *Server) runReviewScan(ctx context.Context, project string, in shared.ProjectBrowseRequest) shared.ReviewSecurity {
	unavailable := func(reason string) shared.ReviewSecurity {
		return shared.ReviewSecurity{Status: "unavailable", Skipped: []string{reason}}
	}
	const noReader = "Trivy needs an isolated project reader. This runtime does not provide one. Retry when a reader is available."
	reader, ok := s.Runtime.(reviewProjectReader)
	if !ok {
		return unavailable(noReader)
	}
	status, data, err := reader.BrowseProject(ctx, project, in)
	// The controller client implements BrowseProject even when the runtime
	// has no checkout route. Never forward the raw controller response.
	switch {
	case errors.Is(err, context.DeadlineExceeded):
		return unavailable("The project reader timed out. Retry shortly.")
	case err != nil:
		return unavailable("Could not reach the project reader. Retry shortly.")
	case status == http.StatusNotFound:
		var problem shared.APIError
		if json.Unmarshal(data, &problem) == nil && problem.Code == "FILE_UNAVAILABLE" {
			return unavailable("The project reader could not open this checkout. Refresh the review and retry.")
		}
		return unavailable(noReader)
	case status == http.StatusConflict:
		return unavailable("The project reader could not verify this revision. Refresh the review and retry.")
	case status != http.StatusOK:
		return unavailable("The project reader could not finish the Trivy scan. Retry shortly.")
	}
	var view shared.RepositoryView
	if len(data) > 2<<20 || json.Unmarshal(data, &view) != nil || view.Review == nil ||
		view.Review.Version != in.Query.Review.Version || view.Review.Security == nil {
		return unavailable("Could not verify the scan report for this revision. Refresh the review and retry.")
	}
	report := view.Review.Security
	switch report.Status {
	case "unavailable":
		return shared.ReviewSecurity{Status: "unavailable", Skipped: report.Skipped, Scanner: report.Scanner}
	case "complete", "partial":
	default:
		return unavailable("The project reader returned an unrecognized scan status. Retry the scan.")
	}
	if report.Status != "complete" {
		report.Verified = nil
	}
	// The scanner released the Git lock to avoid holding up the reviewer.
	// A direct edit or movement of Main in that interval supersedes its output.
	item, err := s.workRepository().Work(ctx, project, in.Checkout)
	if err != nil {
		return unavailable("Could not reload the task to verify the scan. Refresh the review and retry.")
	}
	if _, err := s.currentReview(ctx, item, view.Review.Version); err != nil {
		return shared.ReviewSecurity{Status: "unavailable", Skipped: []string{"The revision could not be verified. Refresh review and retry."}}
	}
	for i, f := range report.Findings {
		if f.Type == "Secret" {
			report.Findings[i].Name = "Suspected secret"
			report.Findings[i].Version, report.Findings[i].Fix = "", ""
		}
	}
	return *report
}

// A draft may outlive its scan, attempt or a same-attempt edit. Re-read the
// candidate under the caller's work lock before recording a finding decision.
func (s *Server) currentReview(ctx context.Context, item shared.WorkItem, version string) (*shared.WorktreeReview, error) {
	if item.FileSpace != "worktree" || s.cfg.SharedWorkspaceID != "" {
		return nil, invalidRequest
	}
	in, err := s.scanInput(ctx, item, version)
	if err != nil {
		return nil, err
	}
	in.Query.Review.Action, in.Query.Review.Version = "approval-preview", ""
	reader, ok := s.Runtime.(reviewProjectReader)
	if !ok {
		return nil, featureError("WORKTREE_REVIEW_CHANGED")
	}
	status, data, err := reader.BrowseProject(ctx, item.ProjectID, in)
	var view shared.RepositoryView
	if err != nil || status != 200 || json.Unmarshal(data, &view) != nil || view.Review == nil || view.Review.Version != version {
		return nil, featureError("WORKTREE_REVIEW_CHANGED")
	}
	return view.Review, nil
}

func (c *reviewScanCache) finding(item shared.WorkItem, version, id, path string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry := c.entries[reviewScanKey{item.ProjectID, item.ID}]
	if entry == nil || entry.version != version || entry.attempt != item.LatestAttemptID || time.Since(entry.started) >= reviewScanTTL {
		return false
	}
	for _, f := range entry.report.Findings {
		if f.ID == id && (path == "" || path == f.Path) {
			return true
		}
	}
	return false
}

package api

import (
	"context"
	"errors"
	"maps"
	"slices"
	"sync"
	"time"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

// Compare the candidate with the live Git trees without changing the tester's
// saved observation or the version they inspected.
type featureView struct {
	store.Feature
	candidateStatus
	FileDelta *featureFileDelta `json:"file_delta,omitempty"`
}

type candidateStatus struct {
	Freshness       string            `json:"freshness,omitempty"`
	Conflicts       []string          `json:"conflicts,omitempty"`
	MainChanges     []mainChange      `json:"main_changes,omitempty"`
	CurrentVersions map[string]string `json:"current_versions,omitempty"`
}

type mainChange struct {
	Name   string `json:"name"`
	Before string `json:"before"`
	After  string `json:"after"`
}

func (s *Server) candidateStatus(ctx context.Context, f store.Feature) candidateStatus {
	if f.Snapshot == nil || len(f.WorkIDs) == 0 {
		return candidateStatus{Freshness: "unavailable"}
	}
	current, err := s.currentSnapshot(ctx, f, false)
	if err == nil {
		// A sibling task may have landed without changing the combined tree.
		// The remaining code approvals must still refer to the new Main.
		return candidateStatus{CurrentVersions: current.Versions}
	}
	if errors.Is(err, errTasksIntegrated) && f.Stage == "accepted" && maps.Equal(current.Attempts, f.Snapshot.Attempts) {
		return candidateStatus{}
	}
	var status candidateStatus
	var conflict candidateConflict
	code, _ := shared.ErrorDetails(err)
	switch {
	case errors.As(err, &conflict):
		status = candidateStatus{Freshness: "conflict", Conflicts: conflict.paths}
	case code.Code == "FEATURE_CANDIDATE_STALE" || code.Code == "FEATURE_NOT_READY" || code.Code == "FEATURE_REVIEWER_REQUIRED":
		status.Freshness = "stale"
	default:
		return candidateStatus{Freshness: "unavailable"}
	}
	for _, actual := range current.Repositories {
		for _, tested := range f.Snapshot.Repositories {
			if actual.Name == tested.Name && actual.Target != tested.Target {
				status.MainChanges = append(status.MainChanges, mainChange{Name: actual.Name, Before: tested.Target, After: actual.Target})
			}
		}
	}
	return status
}

// A project reader can involve a short-lived container. Share each inspection
// between dashboard polls. Only display hints use this cache. Accept, approve,
// download and integrate always rebuild and validate the candidate directly.
type featureCheckCache struct {
	mu     sync.Mutex
	checks map[featureCheckKey]*featureCheck
}

type featureCheckKey struct {
	project, feature string
	revision         int
}

type featureCheck struct {
	done    chan struct{}
	expires time.Time
	status  candidateStatus
}

func (c *featureCheckCache) invalidate(project string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for k := range c.checks {
		if k.project == project {
			delete(c.checks, k)
		}
	}
}

// Discussion can reuse a recent display hint, but must never launch a Git
// inspection or wait for a cold one. A newer task can invalidate a cached hit.
func (c *featureCheckCache) knownFreshness(f store.Feature, tasks []store.FeatureTaskStatus) string {
	if f.Stage != "testing" && f.Stage != "accepted" {
		return ""
	}
	if f.Snapshot == nil || len(f.WorkIDs) == 0 || len(tasks) != len(f.WorkIDs) {
		return "unavailable"
	}
	if f.Brief != f.Snapshot.Brief || slices.ContainsFunc(tasks, func(t store.FeatureTaskStatus) bool { return t.CandidateChanged }) {
		return "stale"
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	entry := c.checks[featureCheckKey{f.ProjectID, f.ID, f.Revision}]
	if entry == nil || !time.Now().Before(entry.expires) {
		return "unknown"
	}
	if entry.status.Freshness != "" {
		return entry.status.Freshness
	}
	return "current"
}

func (s *Server) checkCandidate(ctx context.Context, f store.Feature) candidateStatus {
	c := &s.featureChecks
	k := featureCheckKey{f.ProjectID, f.ID, f.Revision}
	c.mu.Lock()
	if c.checks == nil {
		c.checks = make(map[featureCheckKey]*featureCheck)
	}
	now := time.Now()
	for key, entry := range c.checks {
		if !entry.expires.IsZero() && !now.Before(entry.expires) {
			delete(c.checks, key)
		}
	}
	entry := c.checks[k]
	if entry != nil {
		c.mu.Unlock()
		select {
		case <-entry.done:
			return entry.status
		case <-ctx.Done():
			return candidateStatus{Freshness: "unavailable"}
		}
	}
	entry = &featureCheck{done: make(chan struct{})}
	c.checks[k] = entry
	c.mu.Unlock()

	status := s.candidateStatus(ctx, f)
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.checks[k] != entry {
		// Main moved while the inspection was running.
		status = candidateStatus{Freshness: "unavailable"}
	} else if status.Freshness == "unavailable" || ctx.Err() != nil {
		delete(c.checks, k)
	} else {
		entry.expires = time.Now().Add(30 * time.Second)
	}
	entry.status = status
	close(entry.done)
	return status
}

func (s *Server) featureViews(ctx context.Context, items []store.Feature) []featureView {
	views := make([]featureView, len(items))
	// Bound the number of cold inspections and the time they can hold up
	// Overview. Unavailable checks are retried on the next poll.
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	slots := make(chan struct{}, 2)
	var wg sync.WaitGroup
	for i, f := range items {
		views[i] = newFeatureView(f)
		if f.Stage != "accepted" && f.Stage != "testing" {
			continue
		}
		slots <- struct{}{}
		wg.Go(func() {
			defer func() { <-slots }()
			if ctx.Err() != nil {
				views[i].Freshness = "unavailable"
				return
			}
			views[i].candidateStatus = s.checkCandidate(ctx, f)
		})
	}
	wg.Wait()
	return views
}

// todayStatus uses the recorded test candidate plus any recent inspection.
// Project review still rechecks the live tree before an approval or merge.
func (c *featureCheckCache) todayStatus(f store.Feature, tasks []boardCard) candidateStatus {
	if f.Stage != "testing" && f.Stage != "accepted" {
		return candidateStatus{}
	}
	if f.Snapshot == nil || f.Snapshot.Brief != f.Brief {
		return candidateStatus{Freshness: "stale"}
	}
	for _, t := range tasks {
		if f.Snapshot.Attempts[t.ID] != t.Work.LatestAttemptID || t.Work.State != "awaiting_review" && !f.TaskIntegrated(t.Work) {
			return candidateStatus{Freshness: "stale"}
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	entry := c.checks[featureCheckKey{f.ProjectID, f.ID, f.Revision}]
	if entry != nil && time.Now().Before(entry.expires) {
		return entry.status
	}
	return candidateStatus{}
}

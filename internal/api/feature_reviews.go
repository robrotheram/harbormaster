package api

import (
	"context"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"agent-workbench/internal/forge"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func (s *Server) setReviewPolicy(w http.ResponseWriter, r *http.Request) error {
	id := r.PathValue("id")
	if !s.projectAdmin(w, r, id) {
		return nil
	}
	var in struct {
		Policy   *string `json:"policy"`
		Previous *string `json:"previous"`
	}
	if !decodeRouteBody(w, r, &in) {
		return nil
	}
	if in.Policy == nil || in.Previous == nil || !slices.Contains([]string{"", "require_ci", "provider"}, *in.Policy) {
		return invalidRequest
	}
	unlock := s.operations.Lock("feature:" + id)
	defer unlock()
	s.createMu.Lock()
	defer s.createMu.Unlock()
	project, err := s.Store.Project(r.Context(), id)
	if err != nil {
		return notFound
	}
	if project.ReviewPolicy != *in.Previous {
		return featureError("REVIEW_POLICY_CHANGED")
	}
	project.ReviewPolicy = *in.Policy
	if err := s.Store.SaveProjectMetadata(r.Context(), project); err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, project)
	return nil
}

// Keep authorization independent of the repository name or URL a reviewer
// enters. Only an operator's explicit project grants can select credentials.
func (s *Server) configureReviews(ctx context.Context, f *store.Feature, in featureChange, admin bool, event *store.FeatureEvent) error {
	if in.Targets == nil || in.Reviews == nil || !shared.ValidReviewTargets(in.Targets) || len(in.Reviews) > 17 {
		return invalidRequest
	}
	meta, err := s.Store.Project(ctx, f.ProjectID)
	if err != nil {
		return notFound
	}
	moved := !maps.Equal(f.Targets, in.Targets)
	if !admin && (moved || meta.ReviewPolicy == "require_ci" && f.ReviewLinksConfirmed) {
		return shared.CodedError{Status: 403, Code: "PROJECT_ADMIN_REQUIRED"}
	}
	known := func(name string) bool {
		return name == "" && len(meta.Repositories) != 1 || slices.ContainsFunc(meta.Repositories, func(r shared.ProjectRepository) bool { return name == r.Name })
	}
	var notes []string
	for repo, branch := range in.Targets {
		if !known(repo) {
			return invalidRequest
		}
		notes = append(notes, repoLabel(repo)+" → "+branch)
	}
	for repo, link := range in.Reviews {
		if !known(repo) || !shared.ValidID(link.ConnectionID) || link.Number < 1 || link.Number > 2147483647 {
			return invalidRequest
		}
		c, err := s.Store.ProjectRepository(ctx, f.ProjectID, link.ConnectionID)
		if err != nil {
			return notFound
		}
		notes = append(notes, fmt.Sprintf("%s · %s #%d", repoLabel(repo), c.Repository, link.Number))
	}
	if moved {
		for _, id := range f.WorkIDs {
			item, err := s.workRepository().Work(ctx, f.ProjectID, id)
			if err != nil {
				return workFailure.wrap(err)
			}
			if item.ProviderIntegration != nil || item.Approval != nil && item.Approval.IntegratedAt != nil || shared.Active(item.State) || item.State == "dispatching" || item.State == "queued" {
				return featureError("FEATURE_TARGET_LOCKED")
			}
		}
		if len(f.WorkIDs) > 0 {
			f.Stage = "building"
		}
	}
	slices.Sort(notes)
	event.Note = strings.Join(notes, "\n")
	if len(notes) == 0 {
		event.Note = "Restored the current local branches and removed review links."
	}
	// A policy change must never promote advisory links into trusted evidence.
	f.ReviewLinksConfirmed = admin && len(in.Reviews) > 0
	f.Targets, f.Reviews = in.Targets, in.Reviews
	return nil
}

func repoLabel(name string) string {
	if name == "" {
		return "Project root"
	}
	return name
}

type linkedReview struct {
	Name   string           `json:"name"`
	Link   store.ReviewLink `json:"link"`
	URL    string           `json:"url,omitempty"`
	Review *forge.Review    `json:"review,omitempty"`
	Match  string           `json:"match"`
}

func (s *Server) featureReviews(w http.ResponseWriter, r *http.Request) error {
	if _, ok := s.projectHumanActor(w, r); !ok {
		return nil
	}
	f, err := s.Store.Feature(r.Context(), r.PathValue("id"), r.PathValue("feature"))
	if err != nil {
		return workFailure.wrap(err)
	}
	items := s.readReviews(r.Context(), f)
	shared.JSON(w, 200, map[string]any{"revision": f.Revision, "items": items})
	return nil
}

func reviewMatch(f store.Feature, name string, review forge.Review) string {
	if review.State == "merged" {
		return "merged"
	}
	if f.Snapshot == nil || f.Brief != f.Snapshot.Brief || f.Stage == "building" || f.Stage == "draft" {
		return "no_candidate"
	}
	for _, repo := range f.Snapshot.Repositories {
		if repo.Name != name {
			continue
		}
		return compareReview(repo, review)
	}
	return "no_candidate"
}

func compareReview(repo shared.FeatureTree, review forge.Review) string {
	if repo.Branch == "" || review.Target.Commit == "" {
		return "unavailable"
	}
	if repo.Branch != review.Target.Name || repo.Target != review.Target.Commit {
		return "target_changed"
	}
	if repo.SourceHead == "" {
		return "unpublished"
	}
	if repo.SourceHead != review.Source.Commit {
		return "source_changed"
	}
	return "matched"
}

// Re-read the provider on both decisions. A green run on another commit
// or a different destination cannot cover this revision.
func (s *Server) checkLinkedCI(ctx context.Context, f store.Feature, trees []shared.FeatureTree) error {
	changed := make(map[string]shared.FeatureTree)
	for _, tree := range trees {
		if _, linked := f.Reviews[tree.Name]; linked && tree.Changed {
			changed[tree.Name] = tree
		}
	}
	if len(changed) == 0 {
		return nil
	}
	if !f.ReviewLinksConfirmed {
		return featureError("REVIEW_LINKS_UNCONFIRMED")
	}
	for _, row := range s.readReviews(ctx, f) {
		tree, required := changed[row.Name]
		if !required {
			continue
		}
		if row.Review == nil || row.Review.CI != "passed" {
			return featureError("REVIEW_CI_REQUIRED")
		}
		if row.Review.State != "open" || compareReview(tree, *row.Review) != "matched" {
			return featureError("REVIEW_CI_MISMATCH")
		}
	}
	return nil
}

// Keep slow provider calls off the feature list's polling path. A failed
// lookup leaves other repositories visible, with no inferred success.
func (s *Server) readReviews(ctx context.Context, f store.Feature) []linkedReview {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	hosts, err := s.forgeHosts(ctx)
	rows := make([]linkedReview, 0, len(f.Reviews))
	for _, name := range slices.Sorted(maps.Keys(f.Reviews)) {
		rows = append(rows, linkedReview{Name: name, Link: f.Reviews[name], Match: "unavailable"})
	}
	if err != nil {
		return rows
	}
	var group sync.WaitGroup
	slots := make(chan struct{}, 4)
	for i := range rows {
		slots <- struct{}{}
		group.Go(func() {
			defer func() { <-slots }()
			row := &rows[i]
			c, err := s.Store.ProjectRepository(ctx, f.ProjectID, row.Link.ConnectionID)
			if err != nil {
				return
			}
			for _, host := range hosts {
				if host.Name != c.Host {
					continue
				}
				client := forge.Client{Host: host, HTTP: s.cfg.ForgeHTTP}
				row.URL = client.ReviewURL(c.Repository, row.Link.Number)
				review, err := client.Review(ctx, c.Repository, row.Link.Number)
				if err == nil {
					row.Review = &review
					row.Match = reviewMatch(f, row.Name, review)
				}
				return
			}
		})
	}
	group.Wait()
	return rows
}

// A provider can merge or squash a request while a reviewer has the page
// open. Re-read every request and compare the actual landed Git trees before
// closing any work. This path never publishes a ref or invents an approval.
func (s *Server) verifyProviderIntegration(w http.ResponseWriter, r *http.Request, f *store.Feature) bool {
	ctx := r.Context()
	meta, err := s.Store.Project(ctx, f.ProjectID)
	if err != nil || meta.ReviewPolicy != "provider" {
		shared.Error(w, 409, "REVIEW_POLICY_CHANGED")
		return false
	}
	if len(f.Reviews) > 0 && !f.ReviewLinksConfirmed {
		shared.Error(w, 409, "REVIEW_LINKS_UNCONFIRMED")
		return false
	}
	if f.Reviewer != "" {
		if _, err := s.Store.MemberRole(ctx, f.ProjectID, f.Reviewer); err != nil {
			shared.Error(w, 409, "FEATURE_REVIEWER_REQUIRED")
			return false
		}
	}
	repo := s.workRepository()
	for _, id := range f.WorkIDs {
		item, err := repo.Work(ctx, f.ProjectID, id)
		if err == nil && item.LatestAttemptID == f.Snapshot.Attempts[id] && f.Snapshot.Versions[id] == "" && f.TaskIntegrated(item) {
			continue
		}
		if err != nil || item.State != "awaiting_review" || item.LatestAttemptID != f.Snapshot.Attempts[id] {
			shared.Error(w, 409, "FEATURE_CANDIDATE_STALE")
			return false
		}
		if !s.checkReviewDiscussion(w, r, item) {
			return false
		}
		card, err := s.Store.BoardItem(ctx, f.ProjectID, id)
		if err != nil {
			workFailure.write(w, err)
			return false
		}
		// Dependencies delivered in this same transaction close together.
		card.Dependencies = slices.DeleteFunc(slices.Clone(card.Dependencies), func(dep string) bool { return slices.Contains(f.WorkIDs, dep) })
		if !checkDependencies(w, r, repo, card, true) {
			return false
		}
	}
	rows := s.readReviews(ctx, *f)
	commits := map[string]string{}
	for _, tree := range f.Snapshot.Repositories {
		if !tree.Changed {
			continue
		}
		idx := slices.IndexFunc(rows, func(row linkedReview) bool { return row.Name == tree.Name })
		if idx < 0 || rows[idx].Review == nil {
			shared.Error(w, 409, "PROVIDER_MERGES_PENDING")
			return false
		}
		v := rows[idx].Review
		if v.State != "merged" || v.MergeCommit == "" || v.Target.Name != tree.Branch || tree.SourceHead != "" && tree.SourceHead != v.Source.Commit {
			shared.Error(w, 409, "PROVIDER_MERGES_PENDING")
			return false
		}
		commits[tree.Name] = v.MergeCommit
	}
	if len(commits) == 0 {
		shared.Error(w, 409, "PROVIDER_MERGES_PENDING")
		return false
	}
	current, err := s.featureSnapshot(ctx, *f, shared.FeatureCandidateQuery{Landed: commits})
	if err != nil || current.Brief != f.Snapshot.Brief || !maps.Equal(current.Attempts, f.Snapshot.Attempts) || !maps.Equal(current.Versions, f.Snapshot.Versions) || !slices.Equal(current.Repositories, f.Snapshot.Repositories) {
		s.featureChecks.invalidate(f.ProjectID)
		shared.Error(w, 409, "FEATURE_CANDIDATE_STALE")
		return false
	}
	if !maps.Equal(current.Landed, commits) {
		shared.Error(w, 409, "PROVIDER_TREE_UNVERIFIED")
		return false
	}
	f.Snapshot.Landed = commits
	return true
}

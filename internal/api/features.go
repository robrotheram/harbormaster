package api

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func (s *Server) registerFeatures(mux *shared.ManagementMux) {
	s.registerFeatureBuild(mux)
	shared.GetFeatureReviews.Register(mux, handleRequest(s.featureReviews))
	shared.PostReviewPolicy.Register(mux, handleRequest(s.setReviewPolicy))
	shared.GetFeatures.Register(mux, handleRequest(s.features))
	shared.PostFeatures.Register(mux, handleRequest(s.features))
	shared.GetFeatureSource.Register(mux, handleRequest(s.featureSource))
}

const featureWorkLimit = 16

type featureChange struct {
	Targets     map[string]string           `json:"targets"`
	Reviews     map[string]store.ReviewLink `json:"reviews"`
	Controller  string                      `json:"controller"`
	ID          string                      `json:"id"`
	Revision    int                         `json:"revision"`
	Action      string                      `json:"action"`
	Brief       *store.FeatureBrief         `json:"brief"`
	Work        string                      `json:"work"`
	WorkIDs     []string                    `json:"work_ids"`
	Note        string                      `json:"note"`
	Environment string                      `json:"environment"`
	Key         string                      `json:"idempotency_key"`
}

func featureError(code string) error { return shared.CodedError{Status: 409, Code: code} }

func (s *Server) features(w http.ResponseWriter, r *http.Request) error {
	actor, ok := s.projectHumanActor(w, r)
	if !ok {
		return nil
	}
	ctx, project := r.Context(), r.PathValue("id")
	if r.Method == http.MethodGet {
		items, err := s.Store.Features(ctx, project)
		if err != nil {
			return storageUnavailable
		}
		meta, err := s.Store.Project(ctx, project)
		if err != nil {
			return storageUnavailable
		}
		shared.JSON(w, 200, map[string]any{"items": s.featureViews(ctx, items), "review_policy": meta.ReviewPolicy})
		return nil
	}
	var in featureChange
	if !decodeRouteBody(w, r, &in) {
		return nil
	}
	in.Note = strings.TrimSpace(in.Note)
	if len(in.Note) > 8000 || strings.ContainsRune(in.Note, 0) {
		return invalidRequest
	}
	if in.WorkIDs != nil && (in.Action != "create" || len(in.WorkIDs) == 0 || in.Work != "") {
		return invalidRequest
	}
	if len(in.WorkIDs) > featureWorkLimit {
		return featureError("FEATURE_WORK_LIMIT")
	}
	// Serialize the whole selection against controller transfers. SaveFeature
	// then claims every checkout (or none) within the same transaction.
	locks := []string{"feature:" + project}
	links := in.WorkIDs
	// Acquire the feature and task locks together. The revision check below
	// rejects a link change between this read and acquisition.
	switch in.Action {
	case "provider_integration", "review_settings", "integrated", "release", "verify":
		prior, err := s.Store.Feature(ctx, project, in.ID)
		if err != nil {
			return workFailure.wrap(err)
		}
		if prior.Revision != in.Revision {
			return featureError("FEATURE_CHANGED")
		}
		links = prior.WorkIDs
	}
	if in.Action == "link" || (in.Action == "create" && in.Work != "") {
		links = []string{in.Work}
	}
	for _, id := range links {
		if !shared.ValidID(id) {
			return invalidRequest
		}
		locks = append(locks, "work:"+id)
	}
	unlock := s.operations.Lock(locks...)
	defer unlock()
	var f store.Feature
	if in.Action == "create" {
		if !shared.ValidKey(in.Key) || in.ID != "" || in.Revision != 0 {
			return invalidRequest
		}
		hash := sha256.Sum256([]byte(project + "\x00" + actor + "\x00" + in.Key))
		f = store.Feature{ID: fmt.Sprintf("feature_%x", hash[:16]), ProjectID: project, Stage: "draft", WorkIDs: []string{}}
		if existing, err := s.Store.Feature(ctx, project, f.ID); err == nil {
			shared.JSON(w, 200, existing)
			return nil
		} else if !errors.Is(err, store.ErrNotFound) {
			return storageUnavailable
		}
	} else {
		var err error
		f, err = s.Store.Feature(ctx, project, in.ID)
		if err != nil {
			return workFailure.wrap(err)
		}
		if f.Revision != in.Revision {
			return featureError("FEATURE_CHANGED")
		}
	}
	p := principalFrom(r)
	role, _ := s.Store.MemberRole(ctx, project, actor)
	owner := p.admin || role == "admin" || f.Owner == actor
	if in.Action != "create" && in.Action != "accept" && in.Action != "fail" && in.Action != "decision" && !owner {
		return shared.CodedError{Status: 403, Code: "FEATURE_OWNER_REQUIRED"}
	}
	var task *shared.BoardCreate
	controller := p.human.ID
	event := store.FeatureEvent{Action: in.Action, Note: in.Note, Actor: actor, At: s.now()}
	if f.Stage == "verified" || f.Stage == "abandoned" || f.Stage == "integrated" || f.Stage == "released" {
		if in.Action != "reopen" && in.Action != "release" && in.Action != "verify" {
			return featureError("FEATURE_CHANGED")
		}
	}
	linkWork := func(id string) error {
		item, err := s.workRepository().Work(ctx, project, id)
		if err != nil {
			return workFailure.wrap(err)
		}
		// A private, unstarted workspace thread has no shared task yet.
		// Never include it in a published workspace selection.
		if in.WorkIDs != nil && item.WorkspaceID != "" && item.LatestAttemptID == "" {
			published, err := s.Store.HasBoardItem(ctx, project, id)
			if err != nil {
				return storageFailure.wrap(err)
			}
			if !published {
				return featureError("FEATURE_INVALID_TASK")
			}
		}
		if item.Kind != "software" || item.State == "closed" || item.State == "completed" || slices.Contains(f.WorkIDs, item.ID) || item.FileSpace == "worker" {
			return featureError("FEATURE_INVALID_TASK")
		}
		if item.ControllerID != "" && item.ControllerID != actor && !p.admin && role != "admin" {
			return shared.CodedError{Status: 403, Code: "AGENT_CONTROLLER_REQUIRED"}
		}
		f.WorkIDs = append(f.WorkIDs, item.ID)
		return nil
	}
	switch in.Action {
	case "create", "edit":
		if in.Brief == nil {
			return invalidRequest
		}
		b := in.Brief
		if b.Owner == "" {
			b.Owner = p.human.ID
		}
		if err := s.validateBrief(ctx, project, b); err != nil {
			return err
		}
		if b.Design == "" && b.DesignRevision != 0 {
			return invalidRequest
		}
		if b.Design != "" && (b.Design != f.Design || b.DesignRevision != f.DesignRevision) {
			room, err := s.Store.DesignRoom(ctx, project, -1)
			if err != nil {
				return storageFailure.wrap(err)
			}
			if room.ReportRevision != b.DesignRevision || !strings.Contains(room.Report, b.Design) {
				return featureError("FEATURE_DESIGN_CHANGED")
			}
		}
		if f.Revision > 0 && f.Risk != "local" && (b.Risk == "local" || f.Risk == "critical" && b.Risk != "critical" || f.Reviewer != "" && b.Reviewer != f.Reviewer) && !p.admin && role != "admin" {
			return shared.CodedError{Status: 403, Code: "PROJECT_ADMIN_REQUIRED"}
		}
		if f.Brief > 0 {
			f.Briefs = append(f.Briefs, f.FeatureBrief)
		}
		for _, id := range links {
			if err := linkWork(id); err != nil {
				return err
			}
		}
		if len(links) > 0 {
			event.Note = "Linked " + strings.Join(links, ", ")
		}
		f.FeatureBrief = *b
		f.Brief++
		f.Stage = "draft"
		if len(f.WorkIDs) > 0 {
			f.Stage = "building"
		}
	case "link", "task":
		if len(f.WorkIDs) >= featureWorkLimit {
			return featureError("FEATURE_WORK_LIMIT")
		}
		if in.Action == "link" {
			if err := linkWork(in.Work); err != nil {
				return err
			}
			event.Note = "Linked " + in.Work
		} else {
			if in.Note == "" || len(in.Note) > 256 || strings.ContainsAny(in.Note, "\r\n") {
				return invalidRequest
			}
			if in.Controller != "" {
				if _, err := s.Store.MemberRole(ctx, project, in.Controller); err != nil {
					return shared.CodedError{Status: 400, Code: "ACTIVE_MEMBER_REQUIRED"}
				}
				controller = in.Controller
			}
			task = &shared.BoardCreate{ProjectID: project, Title: in.Note, Kind: "software", IdempotencyKey: shared.NewID("feature_task_")}
		}
		f.Stage = "building"
	case "unlink":
		idx := slices.Index(f.WorkIDs, in.Work)
		if idx < 0 || in.Note == "" {
			return invalidRequest
		}
		item, err := s.workRepository().Work(ctx, project, in.Work)
		if err != nil {
			return workFailure.wrap(err)
		}
		if item.LatestAttemptID != "" && item.State != "closed" {
			return featureError("FEATURE_INVALID_TASK")
		}
		f.WorkIDs = slices.Delete(f.WorkIDs, idx, idx+1)
		event.Note = in.Work + " · " + in.Note
		f.Stage = "building"
		if len(f.WorkIDs) == 0 {
			f.Stage = "draft"
		}
	case "review_settings":
		if err := s.configureReviews(ctx, &f, in, p.admin || role == "admin", &event); err != nil {
			return err
		}
	case "decision":
		if in.Note == "" {
			return invalidRequest
		}
		if f.Stage != "draft" {
			f.Stage = "building"
		}
	case "ready":
		if in.Note == "" || len(f.WorkIDs) == 0 || !validTestURL(in.Environment) {
			return invalidRequest
		}
		if f.Reviewer != "" {
			if _, err := s.Store.MemberRole(ctx, project, f.Reviewer); err != nil {
				return featureError("FEATURE_REVIEWER_REQUIRED")
			}
		}
		if f.Risk != "local" && (f.Reviewer == "" || f.Reviewer == f.Owner) {
			return featureError("FEATURE_REVIEWER_REQUIRED")
		}
		snap, err := s.featureSnapshot(ctx, f, shared.FeatureCandidateQuery{Evidence: true})
		if err != nil {
			return err
		}
		if f.Snapshot != nil {
			f.Previous = append(f.Previous, *f.Snapshot)
		}
		snap.Number = len(f.Previous) + 1
		snap.TestPlan, snap.Environment = in.Note, in.Environment
		event.Note = ""
		f.Snapshot = &snap
		f.ChangedServices = nil
		for _, repo := range snap.Repositories {
			if repo.Changed && repo.Name != "" {
				f.ChangedServices = append(f.ChangedServices, repo.Name)
			}
		}
		f.Stage = "testing"
	case "accept", "fail":
		if f.Stage != "testing" || f.Snapshot == nil || in.Note == "" {
			return featureError("FEATURE_CHANGED")
		}
		if f.Reviewer != "" && actor != f.Reviewer || f.Reviewer == "" && actor != f.Owner && !(p.admin && f.Owner == "") {
			return shared.CodedError{Status: 403, Code: "ASSIGNED_REVIEWER_REQUIRED"}
		}
		if in.Action == "accept" {
			if build := f.Snapshot.Build; build != nil && !s.now().Before(build.ExpiresAt) {
				return featureError("FEATURE_BUILD_EXPIRED")
			}
			if _, err := s.currentSnapshot(ctx, f, false); err != nil {
				s.featureChecks.invalidate(project)
				return err
			}
			for _, service := range f.ChangedServices {
				if !slices.Contains(f.Services, service) {
					return featureError("FEATURE_SCOPE_CHANGED")
				}
			}
			f.Stage = "accepted"
		} else {
			f.Stage = "changes_requested"
		}
	case "provider_integration":
		if f.Stage != "accepted" || f.Snapshot == nil || in.Note == "" || len(f.WorkIDs) == 0 {
			return featureError("FEATURE_CHANGED")
		}
		if !s.verifyProviderIntegration(w, r, &f) {
			return nil
		}
		f.Stage = "integrated"
	case "integrated", "release", "verify":
		direct := in.Action == "integrated" && f.AllowsDirectReview()
		required := map[string]string{"integrated": "accepted", "release": "integrated", "verify": "released"}[in.Action]
		if in.Note == "" || len(f.WorkIDs) == 0 || (!direct && f.Stage != required) {
			return featureError("FEATURE_CHANGED")
		}
		attempts := make(map[string]string, len(f.WorkIDs))
		for _, id := range f.WorkIDs {
			item, err := s.workRepository().Work(ctx, project, id)
			if err != nil {
				return workFailure.wrap(err)
			}
			if !f.TaskIntegrated(item) {
				return featureError("FEATURE_NOT_INTEGRATED")
			}
			attempts[id] = item.LatestAttemptID
		}
		if direct {
			// Keep earlier test observations in history, without crediting
			// them to this delivery or recording an unperformed test.
			if f.Snapshot != nil {
				f.Previous = append(f.Previous, *f.Snapshot)
				f.Snapshot = nil
			}
			f.ChangedServices = nil
			f.IntegratedAttempts = attempts
		} else {
			expected := f.IntegratedAttempts
			if f.Snapshot != nil {
				expected = f.Snapshot.Attempts
			} else if in.Action == "integrated" {
				return featureError("FEATURE_CHANGED")
			}
			if !maps.Equal(attempts, expected) {
				return featureError("FEATURE_NOT_INTEGRATED")
			}
		}
		f.Stage = map[string]string{"integrated": "integrated", "release": "released", "verify": "verified"}[in.Action]
	case "abandon":
		if in.Note == "" {
			return invalidRequest
		}
		f.Stage = "abandoned"
	case "reopen":
		if in.Note == "" {
			return invalidRequest
		}
		f.IntegratedAttempts = nil
		f.Stage = "building"
	default:
		return invalidRequest
	}
	f.UpdatedAt = event.At
	event.Brief = f.Brief
	if f.Snapshot != nil {
		event.Candidate = f.Snapshot.Number
	}
	f.History = append(f.History, event)
	var saveErr error
	if in.Action == "provider_integration" {
		saveErr = s.Store.SaveProviderIntegration(ctx, &f, actor)
	} else {
		saveErr = s.Store.SaveFeature(ctx, &f, task, controller)
	}
	if err := saveErr; err != nil {
		if errors.Is(err, store.ErrFeatureConflict) {
			return featureError("FEATURE_CHANGED")
		}
		if errors.Is(err, store.ErrFeatureSize) {
			return shared.CodedError{Status: 413, Code: "FEATURE_FULL"}
		}
		return storageFailure.wrap(err)
	}
	shared.JSON(w, createStatus(in.Action == "create"), newFeatureView(f))
	return nil
}

func validTestURL(raw string) bool {
	if raw == "" {
		return true
	}
	u, err := url.Parse(raw)
	return err == nil && len(raw) <= 2048 && u.Scheme == "https" && u.Hostname() != "" && u.User == nil
}

func (s *Server) validateBrief(ctx context.Context, project string, b *store.FeatureBrief) error {
	b.Title, b.Example = strings.TrimSpace(b.Title), strings.TrimSpace(b.Example)
	if b.Title == "" || len(b.Title) > 256 || strings.ContainsAny(b.Title, "\r\n") || b.Example == "" || len(b.Example) > 8000 || len(b.Exclusions) > 4000 || len(b.Design) > 24000 || b.DesignRevision < 0 || strings.ContainsRune(b.Title+b.Example+b.Exclusions+b.Design, 0) || !slices.Contains([]string{"local", "shared", "critical"}, b.Risk) {
		return invalidRequest
	}
	for _, member := range []string{b.Owner, b.Reviewer} {
		if member != "" {
			if _, err := s.Store.MemberRole(ctx, project, member); err != nil {
				return shared.CodedError{Status: 400, Code: "ACTIVE_MEMBER_REQUIRED"}
			}
		}
	}
	meta, err := s.Store.Project(ctx, project)
	if err != nil {
		return notFound
	}
	seen := map[string]bool{}
	for _, id := range append(slices.Clone(b.Services), b.TestServices...) {
		if seen[id] || !slices.ContainsFunc(meta.Repositories, func(repo shared.ProjectRepository) bool { return repo.Name == id }) {
			return invalidRequest
		}
		seen[id] = true
	}
	if b.Services == nil || b.TestServices == nil || b.Contracts == nil || len(b.Contracts) > 32 {
		return invalidRequest
	}
	for _, key := range b.Contracts {
		if strings.TrimSpace(key) == "" || len(key) > 120 || strings.ContainsAny(key, "\r\n\x00") {
			return invalidRequest
		}
	}
	return nil
}

func (s *Server) featureInstructions(ctx context.Context, item shared.WorkItem, content string) (string, error) {
	f, err := s.Store.WorkFeature(ctx, item.ProjectID, item.ID)
	if errors.Is(err, store.ErrNotFound) {
		return content, nil
	}
	if err != nil {
		return "", storageUnavailable
	}
	if f.Stage != "building" && f.Stage != "changes_requested" {
		return "", featureError("FEATURE_CHANGED")
	}
	content += fmt.Sprintf("\n\n## Feature brief %d · %s\n\nExpected behavior\n%s\n\nOut of scope\n%s\n\nServices to edit: %s\nTest only: %s\nContracts: %s\nRisk: %s\n%s", f.Brief, f.Title, f.Example, f.Exclusions, strings.Join(f.Services, ", "), strings.Join(f.TestServices, ", "), strings.Join(f.Contracts, ", "), f.Risk, f.Design)
	for _, event := range f.History {
		if event.Action == "decision" {
			content += "\n\nDesign decision\n" + event.Note
		}
	}
	return content, nil
}

// Reopen the handoff without deleting the tester's earlier observation.
// Task feedback stays on the attempt. Only the task ID goes in feature history.
func (s *Server) reopenCandidate(ctx context.Context, item shared.WorkItem, actor, action, note string) error {
	f, err := s.Store.WorkFeature(ctx, item.ProjectID, item.ID)
	if errors.Is(err, store.ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	if f.Stage != "accepted" && f.Stage != "testing" {
		return nil
	}
	f.Stage = "building"
	f.UpdatedAt = s.now().UTC()
	event := store.FeatureEvent{Action: action, Actor: actor, At: f.UpdatedAt, Brief: f.Brief, Note: note}
	if f.Snapshot != nil {
		event.Candidate = f.Snapshot.Number
	}
	f.History = append(f.History, event)
	return s.Store.SaveFeature(ctx, &f, nil, "")
}

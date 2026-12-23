package api

import (
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func (s *Server) registerFeatureBuild(mux *shared.ManagementMux) {
	shared.GetFeatureBuild.Register(mux, handleRequest(s.featureBuild))
	shared.PostFeatureBuild.Register(mux, handleRequest(s.featureBuild))
}

type featureBuildRequest struct {
	Revision  int                         `json:"revision"`
	Candidate int                         `json:"candidate"`
	AppURL    string                      `json:"app_url"`
	Services  []store.FeatureBuildService `json:"services"`
	ExpiresAt time.Time                   `json:"expires_at"`
}

var buildImageDigest = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

// These links are shared with project members. Reject embedded credentials,
// signed query strings and fragments. The control plane never fetches them.
func validBuildURL(raw string) bool {
	return raw != "" && !strings.ContainsAny(raw, " ?#\\") && validTestURL(raw)
}

func (in featureBuildRequest) matches(repositories []shared.FeatureTree) bool {
	if len(in.Services) == 0 || len(in.Services) != len(repositories) {
		return false
	}
	trees := make(map[string]string, len(repositories))
	for _, repo := range repositories {
		trees[repo.Name] = repo.Tree
	}
	for _, service := range in.Services {
		if service.Tree == "" || trees[service.Name] != service.Tree {
			return false
		}
		delete(trees, service.Name)
	}
	return true
}

func (s *Server) featureBuild(w http.ResponseWriter, r *http.Request) error {
	ctx, project := r.Context(), r.PathValue("id")
	actor, ok := s.projectHumanActor(w, r)
	if !ok {
		return nil
	}
	var in featureBuildRequest
	register := r.Method == http.MethodPost
	if register {
		if !s.projectAdmin(w, r, project) || !decodeRouteBody(w, r, &in) {
			return nil
		}
		if !validBuildURL(in.AppURL) || !in.ExpiresAt.After(s.now()) {
			return invalidRequest
		}
		for _, service := range in.Services {
			if !buildImageDigest.MatchString(service.Digest) || service.URL != "" && !validBuildURL(service.URL) {
				return invalidRequest
			}
		}
	}
	unlock := s.operations.Lock("feature:" + project)
	defer unlock()
	f, err := s.Store.Feature(ctx, project, r.PathValue("feature"))
	if err != nil {
		return workFailure.wrap(err)
	}
	snap := f.Snapshot
	if snap == nil || f.Stage != "testing" && f.Stage != "accepted" {
		return featureError("FEATURE_CHANGED")
	}
	if register {
		// Refuse replacement so an observation cannot refer to two deployments.
		if f.Stage != "testing" || in.Revision != f.Revision || snap.Build != nil {
			return featureError("FEATURE_CHANGED")
		}
		if in.Candidate != snap.Number || !in.matches(snap.Repositories) {
			return featureError("FEATURE_CANDIDATE_STALE")
		}
	} else {
		if r.URL.Query().Get("candidate") != strconv.Itoa(snap.Number) {
			return featureError("FEATURE_CANDIDATE_STALE")
		}
		if snap.Build == nil {
			return featureError("FEATURE_CHANGED")
		}
		in.ExpiresAt = snap.Build.ExpiresAt
		if !in.ExpiresAt.After(s.now()) {
			return featureError("FEATURE_BUILD_EXPIRED")
		}
	}
	// Rebuild at launch as well as registration. Dashboard freshness hints
	// can predate a push, an uncommitted edit or a target branch update.
	if _, err := s.currentSnapshot(ctx, f, false); err != nil {
		s.featureChecks.invalidate(project)
		return err
	}
	now := s.now()
	if !in.ExpiresAt.After(now) {
		return featureError("FEATURE_BUILD_EXPIRED")
	}
	if !register {
		shared.JSON(w, 200, snap.Build)
		return nil
	}
	snap.Build = &store.FeatureBuild{AppURL: in.AppURL, Services: in.Services, ExpiresAt: in.ExpiresAt, Actor: actor, At: now}
	f.UpdatedAt = now
	f.History = append(f.History, store.FeatureEvent{Action: "build", Actor: actor, At: now, Brief: f.Brief, Candidate: snap.Number})
	if err := s.Store.SaveFeature(ctx, &f, nil, ""); err != nil {
		switch {
		case errors.Is(err, store.ErrFeatureConflict):
			return featureError("FEATURE_CHANGED")
		case errors.Is(err, store.ErrFeatureSize):
			return shared.CodedError{Status: 413, Code: "FEATURE_FULL"}
		}
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, newFeatureView(f))
	return nil
}

package api

import (
	"agent-workbench/internal/previewsvc"
	"agent-workbench/internal/shared"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
)

// Factory operations use ordinary project authentication and workspace lifecycle.
// They are intentionally separate from work-attempt projection/dispatch.
func (s *Server) registerFactoryEnvironments(mux *shared.ManagementMux) {
	s.registerApplications(mux)
	shared.GetWorkspaceArtifacts.Register(mux, handleRequest(s.getWorkspaceArtifacts))
	shared.GetWorkspaceArtifactContent.Register(mux, handleRequest(s.getWorkspaceArtifactContent))

	shared.PostWorkspaceRetainedPreviews.Register(mux, s.postWorkspaceRetainedPreviews)
	shared.PostWorkspaceServiceRelease.Register(mux, handleRequest(s.postWorkspaceServiceRelease))
	for _, route := range []struct {
		pattern shared.ManagementRoute
		suffix  string
	}{
		{shared.GetWorkspaceService, ""},
		{shared.PostWorkspaceServiceFetch, "/fetch"},
		{shared.PostWorkspaceServiceRevoke, "/revoke"},
	} {
		route.pattern.Register(mux, s.proxyFactoryEnvironment(route.suffix))
	}
}
func (s *Server) factoryForward(w http.ResponseWriter, r *http.Request, id, path string, b []byte) {
	status, out, err := s.Runtime.Agent(r.Context(), id, r.Method, path, b)
	if err != nil || !json.Valid(out) || status < 200 || status > 599 {
		shared.Error(w, 503, "RUNTIME_UNAVAILABLE")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	w.Write(out)
}

// Called under the existing workspace lock by the ordinary durable reconciler.
func (s *Server) reconcileRetainedPreview(ctx context.Context, ws *shared.Workspace) {
	if ws.RetainedPreview == nil || ws.State == "STOPPED" || s.now().Unix() < ws.RetainedPreview.ExpiresAt {
		return
	}
	svc := previewsvc.Service{Runtime: s.Runtime, Lifecycle: s.lifecycle()}
	// Unknown activity, service status or failed termination retains capacity.
	_ = svc.ReleaseExpired(ctx, ws, ws.RetainedPreview.ServiceID)
}

func (s *Server) getWorkspaceArtifacts(w http.ResponseWriter, r *http.Request) error {
	ws, ok := s.workspace(w, r)
	if !ok {
		return nil
	}
	unlock := s.operations.Lock(ws.ID)
	defer unlock()
	ws, ok = s.workspace(w, r)
	if !ok {
		return nil
	}
	if err := s.lifecycle().ObserveTask(r.Context(), &ws); err != nil {
		return runtimeFailure.wrap(err)
	}
	s.factoryForward(w, r, ws.ID, "/v1/artifacts", nil)
	return nil
}

func (s *Server) getWorkspaceArtifactContent(w http.ResponseWriter, r *http.Request) error {
	ws, ok := s.workspace(w, r)
	if !ok {
		return nil
	}
	id := r.PathValue("artifact")
	if !shared.ValidID(id) {
		return invalidRequest
	}
	unlock := s.operations.Lock(ws.ID)
	defer unlock()
	ws, ok = s.workspace(w, r)
	if !ok {
		return nil
	}
	if err := s.lifecycle().ObserveTask(r.Context(), &ws); err != nil {
		return runtimeFailure.wrap(err)
	}
	status, b, err := s.Runtime.Agent(r.Context(), ws.ID, "GET", "/v1/artifacts/"+id+"/content", nil)
	if err != nil || status != 200 {
		shared.Error(w, 503, "EVIDENCE_UNAVAILABLE")
		return nil
	}
	if len(b) > 1<<20 {
		shared.Error(w, 413, "EVIDENCE_READ_BUDGET_EXCEEDED")
		return nil
	}
	shared.JSON(w, 200, map[string]any{"artifact_id": id, "content": b})
	return nil
}

func (s *Server) postWorkspaceRetainedPreviews(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Retained string `json:"retained_workspace_id"`
		Key      string `json:"idempotency_key"`
		Artifact string `json:"artifact_id"`
		TTL      int    `json:"ttl_seconds"`
	}
	if !decodeRouteBody(w, r, &in) {
		return
	}
	coding, ok := s.workspace(w, r)
	if !ok {
		return
	}
	retained, err := s.Store.Workspace(r.Context(), in.Retained)
	if err != nil || retained.ProjectID != coding.ProjectID {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return
	}
	if !s.AuthorizeProject(w, r, retained.ProjectID) {
		return
	}
	unlock := s.operations.Lock(coding.ID, retained.ID)
	defer unlock()
	coding, ok = s.workspace(w, r)
	if !ok {
		return
	}
	retained, err = s.Store.Workspace(r.Context(), in.Retained)
	if err != nil || retained.ProjectID != coding.ProjectID {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return
	}
	svc := previewsvc.Service{Runtime: s.Runtime, Lifecycle: s.lifecycle()}
	if in.Key == "" {
		in.Key = "retain-" + coding.ID + "-" + in.Artifact
	}
	body, err := svc.Retain(r.Context(), coding, &retained, in.Artifact, in.TTL, in.Key)
	if err != nil {
		if errors.Is(err, previewsvc.ErrConflict) {
			shared.Error(w, 409, "IDEMPOTENCY_CONFLICT")
			return
		}
		shared.Error(w, 503, "RETAINED_PREVIEW_UNAVAILABLE")
		return
	}
	var service struct {
		ID        string `json:"id"`
		ExpiresAt int64  `json:"expires_at"`
	}
	if json.Unmarshal(body, &service) != nil || !shared.ValidID(service.ID) || service.ExpiresAt <= 0 {
		shared.Error(w, 503, "INVALID_SERVICE_RESPONSE")
		return
	}
	retained.RetainedPreview = &shared.RetainedPreview{ServiceID: service.ID, SourceWorkspaceID: coding.ID, ArtifactID: in.Artifact, ExpiresAt: service.ExpiresAt}
	if err := s.Store.Save(r.Context(), retained); err != nil {
		shared.Error(w, 503, "RETENTION_METADATA_UNAVAILABLE")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(201)
	w.Write(body)
}

func (s *Server) postWorkspaceServiceRelease(w http.ResponseWriter, r *http.Request) error {
	ws, ok := s.workspace(w, r)
	if !ok {
		return nil
	}
	id := r.PathValue("service")
	if !shared.ValidID(id) {
		return invalidRequest
	}
	unlock := s.operations.Lock(ws.ID)
	defer unlock()
	ws, ok = s.workspace(w, r)
	if !ok {
		return nil
	}
	svc := previewsvc.Service{Runtime: s.Runtime, Lifecycle: s.lifecycle()}
	if ws.State != "STOPPED" {
		if err := svc.ReleaseExpired(r.Context(), &ws, id); err != nil {
			shared.Error(w, 409, "PREVIEW_RELEASE_NOT_CONFIRMED")
			return nil
		}
	}
	shared.JSON(w, 200, map[string]string{"workspace_id": ws.ID, "state": ws.State})
	return nil
}

func (s *Server) proxyFactoryEnvironment(suffix string) http.HandlerFunc {
	return handleRequest(func(w http.ResponseWriter, r *http.Request) error {
		ws, ok := s.workspace(w, r)
		if !ok {
			return nil
		}
		id := r.PathValue("service")
		if !shared.ValidID(id) {
			return invalidRequest
		}
		var b []byte
		if suffix == "/fetch" {
			var in struct {
				Path        string `json:"path"`
				Method      string `json:"method,omitempty"`
				Query       string `json:"query,omitempty"`
				ContentType string `json:"content_type,omitempty"`
				Body        []byte `json:"body,omitempty"`
			}
			if !decodeRouteBody(w, r, &in) {
				return nil
			}
			if in.Path != "" && !shared.ValidProjectFile(strings.TrimSuffix(in.Path, "/")) {
				return invalidRequest
			}
			b, _ = json.Marshal(in)
		}
		// Reads/revocation never restart stopped preview compute.
		s.factoryForward(w, r, ws.ID, "/v1/services/"+id+suffix, b)
		return nil

	})
}

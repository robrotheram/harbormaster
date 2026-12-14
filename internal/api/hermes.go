package api

import (
	"agent-workbench/internal/matrixsetup"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"context"

	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"
)

func validHermesSetup(c shared.HermesSetup) bool {
	if c.Provider != "openai-codex" || len(c.Model) == 0 || len(c.Model) > 128 || c.Revision < 0 || c.Revision > 1000000000 {
		return false
	}
	for _, r := range c.Model {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || strings.ContainsRune("._:/-", r)) {
			return false
		}
	}
	if c.ConnectionProfileID != "" && !shared.ValidID(c.ConnectionProfileID) {
		return false
	}
	if c.Mode == "workspace" {
		return c.Matrix == nil
	}
	if c.Mode == "both" && c.Matrix == nil {
		return true
	}
	if c.Mode != "matrix" && c.Mode != "both" || c.Matrix == nil {
		return false
	}
	m := c.Matrix
	u, e := url.Parse(m.Homeserver)
	if e != nil || len(m.Homeserver) > 512 || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return false
	}
	validID := func(v, prefix string) bool {
		return len(v) > 1 && len(v) <= 255 && strings.HasPrefix(v, prefix) && !strings.ContainsAny(v, " \t\r\n\x00*?#/")
	}
	if !validID(m.BotUserID, "@") || !strings.Contains(m.BotUserID, ":") || len(m.RoomIDs) == 0 || len(m.RoomIDs) > 16 || len(m.SenderIDs) == 0 || len(m.SenderIDs) > 32 {
		return false
	}
	for _, group := range []struct {
		items  []string
		prefix string
	}{{m.RoomIDs, "!"}, {m.SenderIDs, "@"}} {
		seen := map[string]bool{}
		for _, v := range group.items {
			if !validID(v, group.prefix) || seen[v] || group.prefix == "@" && !strings.Contains(v, ":") {
				return false
			}
			seen[v] = true
		}
	}
	return true
}
func (s *Server) hermesAvailable(ctx context.Context) bool {
	return s.hermesRuntimeStatus(ctx) == "available"
}
func (s *Server) hermesRuntimeStatus(ctx context.Context) string {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	caps, err := s.Runtime.Capabilities(ctx)
	if err != nil || caps.SchemaVersion != 1 {
		return "unavailable"
	}
	for _, kind := range caps.AgentKinds {
		if kind == "hermes" {
			return "available"
		}
	}
	return "not_installed"
}
func (s *Server) hermesResponse(ctx context.Context, c shared.HermesSetup) map[string]any {
	status := s.hermesRuntimeStatus(ctx)
	available := status == "available"
	result := map[string]any{"config": c, "saved": c.Revision > 0, "runtime_available": available, "runtime_status": status, "matrix_available": available, "matrix_credential_configured": false, "matrix_state": "disconnected"}
	if c.Matrix != nil {
		result["matrix_credential_configured"] = s.Runtime.MatrixCredentialPresent(ctx, c.ProjectID)
	}
	if workspaces, err := s.Store.Workspaces(ctx); err == nil {
		for _, ws := range workspaces {
			if ws.ProjectID == c.ProjectID && ws.AgentKind == "hermes" {
				result["workspace_id"] = ws.ID
				result["workspace_ready"] = ws.Ready
				if ws.Ready {
					code, b, err := s.Runtime.Agent(ctx, ws.ID, "GET", "/v1/matrix/status", nil)
					var state struct {
						State string `json:"state"`
					}
					if err == nil && code == 200 && json.Unmarshal(b, &state) == nil {
						result["matrix_state"] = state.State
					}
				}
				break
			}
		}
	}
	return result
}

type matrixOnboarding interface {
	Discover(context.Context, string) (string, error)
	Prepare(context.Context, shared.HermesMatrix, string, bool) error
}

var matrixUnavailable = shared.CodedError{Status: http.StatusServiceUnavailable, Code: "MATRIX_UNAVAILABLE"}

func (s *Server) onboarding() matrixOnboarding {
	if s.matrixSetup != nil {
		return s.matrixSetup
	}
	return matrixsetup.New()
}
func (s *Server) registerHermes(mux *shared.ManagementMux) {
	shared.PostProjectHermesAssistant.Register(mux, handleRequest(s.postProjectHermesAssistant))

	shared.PostProjectHermesDiscover.Register(mux, s.postProjectHermesDiscover)
	shared.PostProjectHermesMatrixCredential.Register(mux, s.postProjectHermesMatrixCredential)
	for action, route := range map[string]shared.ManagementRoute{"start": shared.PostProjectHermesMatrixStart, "stop": shared.PostProjectHermesMatrixStop} {
		route.Register(mux, s.hermesAction(action))
	}
	shared.GetProjectHermes.Register(mux, handleRequest(s.getProjectHermes))
	shared.PostProjectHermes.Register(mux, handleRequest(s.postProjectHermes))
}

func (s *Server) postProjectHermesAssistant(w http.ResponseWriter, r *http.Request) error {
	id := r.PathValue("id")
	if !s.AuthorizeProject(w, r, id) {
		return nil
	}
	var input struct {
		Key string `json:"idempotency_key"`
	}
	if !decodeRouteBody(w, r, &input) {
		return nil
	}
	if !shared.ValidKey(input.Key) {
		return invalidRequest
	}
	projectUnlock := s.operations.Lock("project:" + id)
	defer projectUnlock()
	ws, created, err := s.Service.EnsureAssistant(r.Context(), s.Store, id, input.Key, s.cfg.WorkspaceMemory, func() func() { s.createMu.Lock(); return s.createMu.Unlock })
	if err != nil {
		return runtimeFailure.wrap(err)
	}
	shared.JSON(w, createStatus(created), ws)
	return nil
}

func (s *Server) postProjectHermesDiscover(w http.ResponseWriter, r *http.Request) {
	if !s.projectAdmin(w, r, r.PathValue("id")) {
		return
	}
	var body struct {
		Homeserver string `json:"homeserver"`
	}
	if !decodeRouteBody(w, r, &body) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	origin, err := s.onboarding().Discover(ctx, body.Homeserver)
	if err != nil {
		shared.WriteHTTPError(w, err, matrixUnavailable)
		return
	}
	shared.JSON(w, 200, map[string]string{"homeserver": origin})
}

func (s *Server) postProjectHermesMatrixCredential(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !s.projectAdmin(w, r, id) {
		return
	}
	var body struct {
		Token             string `json:"access_token"`
		Revision          int    `json:"revision"`
		AcceptInvitations bool   `json:"accept_invitations"`
	}
	if !decodeRouteBody(w, r, &body) {
		return
	}
	c, err := s.Store.HermesSetup(r.Context(), id)
	if err != nil || c.Matrix == nil {
		shared.Error(w, 409, "MATRIX_SETTINGS_REQUIRED")
		return
	}
	// The operator must be saving a credential for the settings they saw.
	// A project agent changing the homeserver must not redirect this token.
	if body.Revision != c.Revision {
		shared.Error(w, 409, "HERMES_REVISION_CONFLICT")
		return
	}
	if !s.hermesAvailable(r.Context()) {
		shared.Error(w, 409, "HERMES_SETUP_REQUIRED")
		return
	}
	body.Token = strings.TrimSpace(body.Token)
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	err = s.onboarding().Prepare(ctx, *c.Matrix, body.Token, body.AcceptInvitations)
	cancel()
	if err != nil {
		shared.WriteHTTPError(w, err, matrixUnavailable)
		return
	}
	latest, e := s.Store.HermesSetup(r.Context(), id)
	if e != nil || latest.Revision != body.Revision {
		shared.Error(w, 409, "HERMES_REVISION_CONFLICT")
		return
	}
	if s.Runtime.MatrixCredential(r.Context(), id, *c.Matrix, body.Token) != nil {
		shared.Error(w, 400, "MATRIX_CREDENTIAL_REJECTED")
		return
	}
	shared.JSON(w, 200, map[string]bool{"credential_configured": true})
}

func (s *Server) hermesAction(action string) http.HandlerFunc {
	return handleRequest(func(w http.ResponseWriter, r *http.Request) error {
		id := r.PathValue("id")
		if !s.projectAdmin(w, r, id) {
			return nil
		}
		c, err := s.Store.HermesSetup(r.Context(), id)
		if err != nil || (action == "start" && c.Matrix == nil) {
			shared.Error(w, 409, "MATRIX_SETTINGS_REQUIRED")
			return nil
		}
		projectUnlock := s.operations.Lock("project:" + id)
		defer projectUnlock()
		items, err := s.Store.Workspaces(r.Context())
		if err != nil {
			return storageFailure.wrap(err)
		}
		var ws shared.Workspace
		for _, item := range items {
			if item.ProjectID == id && item.AgentKind == "hermes" {
				ws = item
				break
			}
		}
		if ws.ID == "" {
			shared.Error(w, 409, "HERMES_WORKSPACE_REQUIRED")
			return nil
		}
		unlock := s.operations.Lock(ws.ID)
		defer unlock()
		ws, err = s.Store.Workspace(r.Context(), ws.ID)
		if err != nil {
			return storageFailure.wrap(err)
		}
		if err = s.Service.Refresh(r.Context(), &ws); err != nil || !ws.Ready {
			shared.Error(w, 409, "NOT_READY")
			return nil
		}
		if action == "start" {
			err = s.Runtime.MatrixAction(r.Context(), ws.ID, "enable", c.Matrix)
			if coded, ok := shared.ErrorDetails(err); ok && coded.Code == "MATRIX_RESTART_REQUIRED" {
				if ws.ActiveRuns > 0 || ws.BackgroundJobs > 0 {
					shared.Error(w, 409, "WORKSPACE_BUSY")
					return nil
				}
				if e := s.Service.Stop(r.Context(), &ws); e != nil {
					return runtimeFailure.wrap(e)
				}
				if e := s.Service.Start(r.Context(), &ws); e != nil {
					return runtimeFailure.wrap(e)
				}
				err = s.Runtime.MatrixAction(r.Context(), ws.ID, "enable", c.Matrix)
			}
			if err != nil {
				var response error
				if coded, ok := shared.ErrorDetails(err); ok {
					switch coded.Code {
					case "MATRIX_RESTART_REQUIRED", "MATRIX_ALREADY_CONNECTED":
						response = shared.CodedError{Status: http.StatusConflict, Code: coded.Code}
					}
				}
				shared.WriteHTTPError(w, response, shared.CodedError{Status: http.StatusConflict, Code: "MATRIX_CREDENTIAL_REJECTED"})
				return nil
			}
		}
		return s.sendHermesAction(w, r, ws, action)

	})
}

func (s *Server) getProjectHermes(w http.ResponseWriter, r *http.Request) error {
	id := r.PathValue("id")
	if !s.AuthorizeProject(w, r, id) {
		return nil
	}
	c, err := s.Store.HermesSetup(r.Context(), id)
	if err == store.ErrNotFound {
		c = shared.HermesSetup{ProjectID: id, Provider: "openai-codex", Mode: "both"}
	} else if err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, s.hermesResponse(r.Context(), c))
	return nil
}

func (s *Server) postProjectHermes(w http.ResponseWriter, r *http.Request) error {
	id := r.PathValue("id")
	if !s.AuthorizeProject(w, r, id) {
		return nil
	}
	var c shared.HermesSetup
	if !decodeRouteBody(w, r, &c) {
		return nil
	}
	if c.ProjectID != id {
		shared.Error(w, 400, "PROJECT_MISMATCH")
		return nil
	}
	if !validHermesSetup(c) {
		shared.Error(w, 400, "INVALID_HERMES_SETUP")
		return nil
	}
	if c.ConnectionProfileID != "" {
		p, err := s.Store.ConnectionProfile(r.Context(), c.ConnectionProfileID)
		if err != nil || p.Policy.Mode == "open" {
			shared.Error(w, 400, "INVALID_HERMES_CONNECTION_PROFILE")
			return nil
		}
	}
	previous := c.Revision
	c.Revision++
	now := s.now()
	c.UpdatedAt = &now
	err := s.Store.SaveHermesSetup(r.Context(), c, previous)
	if errors.Is(err, store.ErrHermesRevision) {
		shared.Error(w, 409, "HERMES_REVISION_CONFLICT")
		return nil
	}
	if err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, s.hermesResponse(r.Context(), c))
	return nil
}

func (s *Server) sendHermesAction(w http.ResponseWriter, r *http.Request, ws shared.Workspace, action string) error {
	code, b, err := s.Runtime.Agent(r.Context(), ws.ID, "POST", "/v1/matrix/"+action, nil)
	if err != nil || (code != 200 && code != 202) {
		_ = s.Runtime.MatrixAction(r.Context(), ws.ID, "disable", nil)
		shared.Error(w, 503, "MATRIX_UNAVAILABLE")
		return nil
	}
	if action == "stop" {
		_ = s.Runtime.MatrixAction(r.Context(), ws.ID, "disable", nil)
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	w.Write(b)
	return nil
}

package api

import (
	"agent-workbench/internal/store"
	"context"
	"crypto/subtle"
	"net/http"
	"slices"
	"strings"
	"time"

	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/shared"
)

type principalKey struct{}
type principal struct {
	human         shared.HumanIdentity
	admin         bool
	localOperator bool
	projectID     string
}

func (s *Server) authenticate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if got == r.Header.Get("Authorization") || got == "" {
			shared.Error(w, 401, "UNAUTHORIZED")
			return
		}
		p := principal{}
		valid := s.cfg.Token != "" && subtle.ConstantTimeCompare([]byte(got), []byte(s.cfg.Token)) == 1
		if valid {
			p.admin = true
		} else if s.cfg.DashboardLocalOperatorToken != "" && subtle.ConstantTimeCompare([]byte(got), []byte(s.cfg.DashboardLocalOperatorToken)) == 1 {
			if !shared.LocalDashboardRouteAllowed(r.Method, r.URL.Path) {
				shared.Error(w, 403, "OPERATOR_ACCESS_REQUIRED")
				return
			}
			r.Header.Del(subscriptionUserHeader)
			p.localOperator = true
			p.admin = true
			valid = true
		} else if human, err := shared.VerifyHumanAccess(s.cfg.HumanSigningKey, got, s.now()); err == nil {
			p.human = human
			p.admin = s.cfg.PlatformAdminEmails[human.Email] && shared.LocalDashboardRouteAllowed(r.Method, r.URL.Path)
			valid = true
		} else if project, err := shared.VerifyProjectAccess(s.cfg.ProjectSigningKey, got, s.now()); err == nil {
			p.projectID = project
			valid = true
		} else {
			for token, id := range s.cfg.ProjectTokens {
				if token != "" && subtle.ConstantTimeCompare([]byte(got), []byte(token)) == 1 && shared.ValidID(id) {
					p.projectID = id
					valid = true
				}
			}
		}
		if !valid {
			shared.Error(w, 401, "UNAUTHORIZED")
			return
		}
		// Shared-worker mode intentionally crosses project storage boundaries. It is
		// not an execution environment for explicit per-project human membership.
		if p.human.ID != "" && s.cfg.SharedWorkspaceID != "" && !shared.SharedHumanRouteAllowed(r.Method, r.URL.Path) {
			shared.Error(w, 409, "PROJECT_ISOLATED_WORKERS_REQUIRED")
			return
		}
		ctx := context.WithValue(r.Context(), principalKey{}, p)
		if p.human.ID != "" {
			ctx = shared.WithWorkspaceQuotaUser(ctx, p.human.ID)
		}
		if p.human.ID != "" || !p.admin {
			actor := p.human.ID
			if actor == "" {
				actor = "project-credential"
			}
			ctx = orchestration.WithWorkActor(ctx, actor)
		}
		if !p.admin || p.subscriptionOwner() != "" {
			ctx = store.WithWorkspaceViewer(ctx, p.workspaceOwner())
		}
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// ProjectForRequest resolves a list filter against verified transport identity.
// An operator can list resources across projects.
func (s *Server) ProjectForRequest(w http.ResponseWriter, r *http.Request, requested string) (string, bool) {
	p, ok := r.Context().Value(principalKey{}).(principal)
	if !ok {
		shared.Error(w, 401, "UNAUTHORIZED")
		return "", false
	}
	project, err := s.projectForPrincipal(r.Context(), p, requested)
	if err != nil {
		requestFailure.write(w, err)
		return "", false
	}
	return project, true
}

func (s *Server) projectForPrincipal(ctx context.Context, p principal, requested string) (string, error) {
	if requested == "" {
		requested = p.projectID
	}
	if requested == "" && p.admin {
		return "", nil
	}
	if p.human.ID != "" && !p.admin {
		if !shared.ValidID(requested) {
			return "", shared.CodedError{Status: http.StatusBadRequest, Code: "PROJECT_REQUIRED"}
		}
		if _, err := s.Store.MemberRole(ctx, requested, p.human.ID); err != nil {
			return "", shared.CodedError{Status: http.StatusNotFound, Code: "NOT_FOUND_OR_FORBIDDEN"}
		}
	}
	if !shared.ValidID(requested) || (!p.admin && p.human.ID == "" && p.projectID != requested) {
		return "", shared.CodedError{Status: http.StatusNotFound, Code: "NOT_FOUND_OR_FORBIDDEN"}
	}
	if _, err := s.Store.Project(ctx, requested); err != nil {
		return "", shared.CodedError{Status: http.StatusNotFound, Code: "NOT_FOUND_OR_FORBIDDEN"}
	}
	return requested, nil
}

func (s *Server) authorizeProject(ctx context.Context, p principal, id string) error {
	if id == "" {
		return shared.CodedError{Status: http.StatusNotFound, Code: "NOT_FOUND_OR_FORBIDDEN"}
	}
	if !p.admin && p.human.ID == "" && p.projectID == "" {
		return shared.CodedError{Status: http.StatusUnauthorized, Code: "UNAUTHORIZED"}
	}
	_, err := s.projectForPrincipal(ctx, p, id)
	return err
}

func (s *Server) AuthorizeProject(w http.ResponseWriter, r *http.Request, id string) bool {
	p := principalFrom(r)
	if err := s.authorizeProject(r.Context(), p, id); err != nil {
		requestFailure.write(w, err)
		return false
	}
	return true
}

func (s *Server) admin(w http.ResponseWriter, r *http.Request) bool {
	p, ok := r.Context().Value(principalKey{}).(principal)
	if !ok || !p.admin {
		shared.Error(w, 403, "FORBIDDEN")
		return false
	}
	return true
}
func (s *Server) registerDomains(mux *shared.ManagementMux) {
	shared.GetProjectWorkerLimit.Register(mux, handleRequest(s.workerLimit))
	shared.PostProjectWorkerLimit.Register(mux, handleRequest(s.workerLimit))
	shared.GetGlobalWorkerLimit.Register(mux, handleRequest(s.workerLimit))
	shared.PostGlobalWorkerLimit.Register(mux, handleRequest(s.workerLimit))
	shared.PostCheckWorkerLimits.Register(mux, handleRequest(s.checkWorkerLimits))
	s.registerMembership(mux)
	shared.GetProjectCapabilities.Register(mux, s.getProjectCapabilities)
	shared.PostProjectAgentAccess.Register(mux, handleRequest(s.postProjectAgentAccess))
	shared.GetProjects.Register(mux, handleRequest(s.getProjects))
	shared.PostProjects.Register(mux, handleRequest(s.postProjects))
	shared.PostProjectRename.Register(mux, handleRequest(s.postProjectRename))
}

func (s *Server) getProjectCapabilities(w http.ResponseWriter, r *http.Request) {
	if !s.AuthorizeProject(w, r, r.PathValue("id")) {
		return
	}
	p := principalFrom(r)
	shared.JSON(w, 200, map[string]any{"can_import": p.admin, "requires_agent_selection": s.cfg.RequireAgentSelection, "can_start": p.admin || s.cfg.SharedWorkspaceID == "", "import_reason": "Repository imports use platform-managed connections. Ask a platform operator to import issues into this project.", "start_reason": "Starting agents requires a project-isolated worker. Ask a platform operator to configure project isolation."})
}

func (s *Server) postProjectAgentAccess(w http.ResponseWriter, r *http.Request) error {
	if !s.admin(w, r) || !s.AuthorizeProject(w, r, r.PathValue("id")) {
		return nil
	}
	var input struct {
		TTL int64 `json:"ttl_seconds"`
	}
	if !decodeRouteBody(w, r, &input) {
		return nil
	}
	if input.TTL == 0 {
		input.TTL = 3600
	}
	if input.TTL < 60 || input.TTL > 3600 {
		return invalidRequest
	}
	expires := s.now().Add(time.Duration(input.TTL) * time.Second)
	token, err := shared.IssueProjectAccess(s.cfg.ProjectSigningKey, r.PathValue("id"), expires)
	if err != nil {
		shared.Error(w, 503, "CREDENTIAL_UNAVAILABLE")
		return nil
	}
	shared.JSON(w, 201, map[string]any{"project_id": r.PathValue("id"), "access_token": token, "expires_at": expires})
	return nil
}

func (s *Server) getProjects(w http.ResponseWriter, r *http.Request) error {
	p := principalFrom(r)
	project, ok := "", true
	if p.human.ID == "" {
		project, ok = s.ProjectForRequest(w, r, "")
	}
	if !ok {
		return nil
	}
	items, err := s.Store.Projects(r.Context())
	if err != nil {
		return storageFailure.wrap(err)
	}
	if project != "" || (p.human.ID != "" && !p.admin) {
		filtered := []shared.Project{}
		for _, item := range items {
			role, _ := s.Store.MemberRole(r.Context(), item.ID, p.human.ID)
			if item.ID == project || (p.human.ID != "" && role != "") {
				filtered = append(filtered, item)
			}
		}
		items = filtered
	}
	response := map[string]any{"items": items}
	if s.cfg.Assistant != nil && p.subscriptionOwner() != "" {
		response["today_enabled"] = true
		if s.matrixEnabled() {
			response["matrix_enabled"] = true
		}
	}
	shared.JSON(w, 200, response)
	return nil
}

func (s *Server) postProjects(w http.ResponseWriter, r *http.Request) error {
	p := principalFrom(r)
	if p.human.ID == "" && !s.admin(w, r) {
		return nil
	}
	var input struct {
		Repositories []shared.ProjectRepository `json:"repositories,omitempty"`
		Name         string                     `json:"name"`
		Key          string                     `json:"idempotency_key"`
		Sample       bool                       `json:"sample,omitempty"`
	}
	if !decodeRouteBody(w, r, &input) {
		return nil
	}
	input.Name = strings.TrimSpace(input.Name)
	if !shared.ValidProjectRepositories(input.Repositories) || input.Name == "" || len(input.Name) > 80 || strings.ContainsAny(input.Name, "\r\n\x00") || !shared.ValidKey(input.Key) {
		return invalidRequest
	}
	if p.human.ID != "" {
		if !p.admin && s.cfg.ProjectCreatorEmails != nil && !s.cfg.ProjectCreatorEmails[p.human.Email] {
			shared.Error(w, 403, "PROJECT_CREATION_NOT_APPROVED")
			return nil
		}
		input.Key = p.human.ID + ":" + input.Key
	}
	s.createMu.Lock()
	defer s.createMu.Unlock()
	old, err := s.Store.ProjectByKey(r.Context(), input.Key)
	if err == nil {
		if old.Name != input.Name || old.Sample != input.Sample || !slices.Equal(old.Repositories, input.Repositories) {
			shared.Error(w, 409, "IDEMPOTENCY_CONFLICT")
			return nil
		}
		if !s.provisionProjectNamespace(w, r, &old) {
			return nil
		}
		if !s.ensureCreator(w, r, old.ID) {
			return nil
		}
		shared.JSON(w, 200, old)
		return nil
	}
	if err != store.ErrNotFound {
		return storageFailure.wrap(err)
	}
	if p.human.ID != "" && s.cfg.MaxProjectsPerUser > 0 {
		count, err := s.Store.CreatedProjectCount(r.Context(), p.human.ID)
		if err != nil {
			return storageFailure.wrap(err)
		}
		if count >= s.cfg.MaxProjectsPerUser {
			shared.Error(w, 429, "QUOTA_EXCEEDED")
			return nil
		}
	}
	projects, err := s.Store.Projects(r.Context())
	if err != nil {
		return storageFailure.wrap(err)
	}
	if len(projects) >= 100 {
		shared.Error(w, 429, "QUOTA_EXCEEDED")
		return nil
	}
	project := shared.Project{ID: shared.NewID("prj_"), Name: input.Name, Sample: input.Sample, Repositories: input.Repositories, CreatedAt: s.now()}
	if s.cfg.ProvisionProjectNamespaces {
		project.DeploymentNamespace = shared.ProjectNamespace(project.ID)
	}
	if err := s.Store.CreateProject(r.Context(), project, input.Key); err != nil {
		return storageFailure.wrap(err)
	}
	if !s.provisionProjectNamespace(w, r, &project) {
		return nil
	}
	if !s.ensureCreator(w, r, project.ID) {
		return nil
	}
	shared.JSON(w, 201, project)
	return nil
}

func (s *Server) postProjectRename(w http.ResponseWriter, r *http.Request) error {
	if !s.projectAdmin(w, r, r.PathValue("id")) {
		return nil
	}
	var input struct {
		Name string `json:"name"`
	}
	if !decodeRouteBody(w, r, &input) {
		return nil
	}
	input.Name = strings.TrimSpace(input.Name)
	if input.Name == "" || len(input.Name) > 80 || strings.ContainsAny(input.Name, "\r\n\x00") {
		return invalidRequest
	}
	s.createMu.Lock()
	defer s.createMu.Unlock()
	project, err := s.Store.RenameProject(r.Context(), r.PathValue("id"), input.Name)
	if err == store.ErrNotFound {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil
	}
	if err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, project)
	return nil
}

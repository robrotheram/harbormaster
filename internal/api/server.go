package api

import (
	"context"

	"encoding/json"
	"io"
	"maps"
	"net/http"
	"net/url"
	pathpkg "path"
	"slices"
	"strings"
	"sync"
	"time"

	assistant "agent-workbench/assistant/protocol"
	"agent-workbench/internal/coordination"
	"agent-workbench/internal/datasources"
	"agent-workbench/internal/mcpauth"
	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/projectfiles"
	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"agent-workbench/internal/subscriptions"
	"agent-workbench/internal/workspacesvc"
)

type Config struct {
	DataSources *datasources.Catalog
	Assistant   *assistant.Client
	MatrixToken string
	workspacesvc.Config
	ForgeConfigPath             string
	ForgeHTTP                   *http.Client
	MCPToken, MCPExchangeToken  string
	ProjectFiles                projectfiles.Blobs
	RequireScopedCredentials    bool
	Version                     string
	DashboardReadToken          string
	DashboardLocalOperatorToken string
	HumanSigningKey             string
	ProjectSigningKey           string
	ProjectCreatorEmails        map[string]bool
	PlatformAdminEmails         map[string]bool
	MaxProjectsPerUser          int
	CredentialKeys              CredentialKeys
	SubscriptionGatewayToken    string
	RequireAgentSelection       bool
	DefaultWorkProvider         string
	VerifySubscriptionGrant     func(context.Context, string, string, string) bool
	ProvisionProjectNamespaces  bool
	Token                       string
	ProjectTokens               map[string]string
	WorkspaceMemory             int64
	HealthEndpoints             map[string]string
}
type Server struct {
	matrixState     matrixState
	reviewScans     reviewScanCache
	featureChecks   featureCheckCache
	designEvents    designSubscribers
	refreshCodex    func(context.Context, subscriptions.Credential, time.Time) (subscriptions.Credential, error)
	coordination    *coordination.Service
	schedulerCursor orchestration.Cursor
	workReady       chan struct{}
	attemptEvents   attemptUpdates
	eventCache      map[string]*workspaceEventCache
	Store           *store.Store
	*workspacesvc.Service
	cfg        Config
	mu         sync.Mutex
	createMu   sync.Mutex
	eventsMu   sync.Mutex
	operations workspacesvc.Coordinator
	now        func() time.Time
	health     map[string]map[string]any
}

func New(s *store.Store, rt protocol.Runtime, c Config) *Server {
	if c.DataSources == nil {
		c.DataSources = datasources.NewCatalog()
	}
	if c.IdleTimeout == 0 {
		c.IdleTimeout = 60 * time.Minute
	}
	if !c.RequireScopedCredentials && c.DashboardReadToken == "" {
		c.DashboardReadToken = shared.DashboardReadToken(c.Token)
	}
	if !c.RequireScopedCredentials && c.HumanSigningKey == "" {
		c.HumanSigningKey = c.Token
	}
	if !c.RequireScopedCredentials && c.ProjectSigningKey == "" {
		c.ProjectSigningKey = c.Token
	}
	if c.Limits.Created == 0 {
		c.Limits.Created = 100
	}
	c.Limits.SharedWorker = c.SharedWorkspaceID != ""
	if c.Limits.CPU == 0 {
		c.Limits.CPU = 4
	}
	if c.Limits.Memory == 0 {
		c.Limits.Memory = 2 << 30
	}
	if c.WorkspaceMemory == 0 {
		c.WorkspaceMemory = 512 << 20
	}
	tokens := map[string]string{}
	maps.Copy(tokens, c.ProjectTokens)
	c.ProjectTokens = tokens
	server := &Server{refreshCodex: subscriptions.RefreshCodex, Store: s, cfg: c, now: func() time.Time { return time.Now().UTC() }, health: map[string]map[string]any{}, workReady: make(chan struct{}, 1)}
	server.attemptEvents.ready = make(chan attemptTarget, 64)
	server.Service = &workspacesvc.Service{Store: s, Runtime: rt, Config: &server.cfg.Config, Now: func() time.Time { return server.now() }, Coordinator: &server.operations, BeforeStop: func(ctx context.Context, ws shared.Workspace) {
		server.syncHistory(ctx, ws, 16, 4*time.Second)
	}, ReviewCapacity: server.reviewCapacity}
	server.coordination = &coordination.Service{DB: s.DB, Blobs: server.projectBlobStore}
	return server
}

var runtimeUnavailable = shared.CodedError{Status: http.StatusServiceUnavailable, Code: "RUNTIME_UNAVAILABLE"}

func (s *Server) workspace(w http.ResponseWriter, r *http.Request) (shared.Workspace, bool) {
	id := r.PathValue("id")
	if !shared.ValidID(id) {
		requestFailure.write(w, invalidRequest)
		return shared.Workspace{}, false
	}
	ws, e := s.Store.Workspace(r.Context(), id)
	if e != nil {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return ws, false
	}
	if s.cfg.SharedWorkspaceID != "" && !s.sharedWorkspace(ws) {
		shared.Error(w, 409, "SHARED_WORKSPACE_ONLY")
		return ws, false
	}
	if s.sharedWorkspace(ws) {
		if _, ok := s.ProjectForRequest(w, r, ""); !ok {
			return ws, false
		}
		ws.Shared = true
	} else if !s.AuthorizeProject(w, r, ws.ProjectID) {
		return ws, false
	}
	return ws, true
}
func mutationKey(w http.ResponseWriter, r *http.Request) bool {
	var b struct {
		Key string `json:"idempotency_key"`
	}
	if !decodeRouteBody(w, r, &b) {
		return false
	}
	if !shared.ValidKey(b.Key) {
		requestFailure.write(w, invalidRequest)
		return false
	}
	return true
}

func workspaceProxy(s *Server, forward func(http.ResponseWriter, *http.Request, string, string)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ws, ok := s.workspace(w, r)
		if !ok {
			return
		}
		if !s.projectAdmin(w, r, ws.ProjectID) {
			return
		}
		if !privateChatTarget(principalFrom(r), ws) {
			shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
			return
		}
		if ws.AgentKind != "t3" && !ws.ConsoleEnabled {
			shared.Error(w, 409, "CONSOLE_UPGRADE_REQUIRED")
			return
		}
		forward(w, r, ws.ID, r.PathValue("path"))
	}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		ctx, c := context.WithTimeout(r.Context(), time.Second)
		defer c()
		if err := s.Store.DB.PingContext(ctx); err != nil {
			storageFailure.write(w, err)
			return
		}
		shared.JSON(w, 200, map[string]string{"status": "ok"})
	})
	if len(s.cfg.MCPExchangeToken) >= 32 {
		mux.Handle("POST /v1/mcp/exchange", mcpauth.Handler(s.cfg.MCPExchangeToken, s.cfg.ProjectSigningKey, s.cfg.MCPToken, s.now))
	}
	secured := &shared.ManagementMux{}
	s.registerConnectionProfiles(secured)
	s.registerAgentModels(secured)
	s.registerWorkspaceSettings(secured)
	s.registerConsoleUpgrade(secured)
	s.registerDomains(secured)
	s.registerProjectFiles(secured)
	s.registerDesignRoom(secured)
	s.registerProjectRepositories(secured)
	s.registerProjectNamespaces(secured)
	s.registerEvents(secured)
	s.registerHistory(secured)
	s.registerOrchestration(secured)
	s.registerWork(secured)
	shared.GetBuildSpaces.Register(secured, handleRequest(s.buildSpaces))
	shared.PostBuildSpaces.Register(secured, handleRequest(s.buildSpaces))
	shared.GetConversationPreferences.Register(secured, handleRequest(s.conversationPreferences))
	shared.PostConversationPreferences.Register(secured, handleRequest(s.conversationPreferences))
	s.registerForges(secured)
	s.registerSubscriptions(secured)
	s.registerBoard(secured)
	if s.matrixEnabled() {
		mux.Handle("POST "+assistant.MatrixConfigPath, shared.RequireToken(s.cfg.MatrixToken, handleRequest(s.matrixPoll)))
		mux.Handle("POST "+assistant.MatrixPath, shared.RequireToken(s.cfg.MatrixToken, handleRequest(s.matrixCommand)))
	}
	shared.PostMatrixSettings.Register(secured, handleRequest(s.matrixSettings))
	shared.PostTodayMatrix.Register(secured, handleRequest(s.matrixAccount))
	shared.GetTodayWork.Register(secured, handleRequest(s.todayWork))
	shared.GetToday.Register(secured, handleRequest(s.today))
	shared.PostTodayOrder.Register(secured, handleRequest(s.today))
	s.registerFeatures(secured)
	s.registerCoordinationRuntime(secured)
	s.registerAnalysis(secured)
	s.registerFactoryEnvironments(secured)
	s.registerDeletion(secured)
	s.registerTerminals(secured)
	shared.GetWorkspaceSetup.Register(secured, s.workerSetup)
	shared.PostWorkspaceSetup.Register(secured, s.workerSetup)
	shared.PostFileHandoffs.Register(secured, s.shareFile)
	shared.WorkspaceDesktopByPath.Register(secured, workspaceProxy(s, s.Runtime.Desktop))
	shared.WorkspaceConsoleByPath.Register(secured, workspaceProxy(s, func(w http.ResponseWriter, r *http.Request, id, path string) {
		route := strings.ToLower(strings.TrimPrefix(pathpkg.Clean("/"+path), "/"))
		if (route == "api/auth" || strings.HasPrefix(route, "api/auth/")) && !(route == "api/auth/session" && r.Method == http.MethodGet) && !s.admin(w, r) {
			return
		}
		s.Runtime.Console(w, r, id, path)
	}))
	shared.PostWorkspaces.Register(secured, handleRequest(s.postWorkspaces))
	shared.GetWorkspaces.Register(secured, handleRequest(s.getWorkspaces))
	shared.GetWorkspace.Register(secured, s.getWorkspace)
	shared.GetWorkspaceStartReadiness.Register(secured, s.getWorkspaceStartReadiness)
	shared.PostWorkspaceStart.Register(secured, s.workspaceMutation(s.startWorkspace))
	shared.PostWorkspaceStop.Register(secured, s.workspaceMutation(s.Service.Stop))
	forceStop := s.workspaceMutation(s.Service.ForceStop)
	shared.PostWorkspaceForceStop.Register(secured, func(w http.ResponseWriter, r *http.Request) {
		if s.admin(w, r) {
			forceStop(w, r)
		}
	})

	shared.PostWorkspaceTasks.Register(secured, handleRequest(s.postWorkspaceTasks))
	shared.GetWorkspaceTask.Register(secured, s.getWorkspaceTask)
	shared.GetWorkspaceTaskResult.Register(secured, s.getWorkspaceTaskResult)
	shared.PostWorkspaceTaskCancel.Register(secured, s.postWorkspaceTaskCancel)
	shared.GetUsage.Register(secured, handleRequest(s.getUsage))
	mux.Handle("/v1/", s.authenticate(secured))
	return mux
}
func (s *Server) taskRoute(w http.ResponseWriter, r *http.Request, suffix string, mutation bool) {
	id := r.PathValue("task")
	if !shared.ValidID(id) {
		requestFailure.write(w, invalidRequest)
		return
	}
	var b []byte
	if mutation {
		var req struct {
			Key string `json:"idempotency_key"`
		}
		if !decodeRouteBody(w, r, &req) {
			return
		}
		if !shared.ValidKey(req.Key) {
			requestFailure.write(w, invalidRequest)
			return
		}
		b, _ = json.Marshal(req)
	}
	query := ""
	noStart := false
	if suffix == "/result" {
		q := url.Values{}
		for k, vs := range r.URL.Query() {
			if k == "no_start" && len(vs) == 1 && vs[0] == "1" {
				noStart = true
				continue
			}
			if (k != "offset" && k != "limit") || len(vs) != 1 {
				requestFailure.write(w, invalidRequest)
				return
			}
			q.Set(k, vs[0])
		}
		if len(q) > 0 {
			query = "?" + q.Encode()
		}
	}
	unlock := s.operations.Lock(r.PathValue("id"))
	defer unlock()
	ws, ok := s.privateWorkspace(w, r)
	if !ok {
		return
	}
	if noStart {
		if err := s.Service.Refresh(r.Context(), &ws); err != nil {
			runtimeFailure.write(w, err)
			return
		}
		if !ws.Ready {
			shared.Error(w, 409, "WORKSPACE_STOPPED")
			return
		}
	} else if e := s.Service.ObserveTask(r.Context(), &ws); e != nil {
		runtimeFailure.write(w, e)
		return
	}
	s.forward(w, r, ws.ID, r.Method, "/v1/tasks/"+id+suffix+query, b, suffix != "/result")
}
func (s *Server) forward(w http.ResponseWriter, r *http.Request, id, method, path string, b []byte, metadata bool) {
	status, out, e := s.Runtime.Agent(r.Context(), id, method, path, b)
	if e != nil {
		shared.Error(w, 503, "RUNTIME_UNAVAILABLE")
		return
	}
	if status < 200 || status >= 300 {
		var ae shared.APIError
		if json.Unmarshal(out, &ae) != nil || !safeError(ae.Code) {
			shared.Error(w, 503, "WORKSPACE_UNAVAILABLE")
			return
		}
		shared.Error(w, status, ae.Code)
		return
	}
	if metadata {
		var t shared.Task
		if json.Unmarshal(out, &t) != nil || !shared.ValidTask(t, id) {
			shared.Error(w, 503, "INVALID_WORKSPACE_RESPONSE")
			return
		}
		t.ErrorCode = shared.SanitizedTaskError(t.ErrorCode)
		if err := s.Store.SaveTask(r.Context(), t); err != nil {
			storageFailure.write(w, err)
			return
		}
		shared.JSON(w, status, t)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(out)
}
func safeError(code string) bool {
	switch code {
	case "INVALID_REQUEST", "NOT_FOUND_OR_FORBIDDEN", "IDEMPOTENCY_CONFLICT", "QUEUE_FULL", "STORAGE_UNAVAILABLE", "WORKSPACE_STOPPING":
		return true
	}
	return false
}
func (s *Server) usage(ctx context.Context, items []shared.Workspace, project string) (map[string]any, error) {
	limits, err := s.Store.WorkerLimits(ctx, project, s.cfg.WorkerDefaults)
	if err != nil {
		return nil, err
	}
	limit := limits.Global
	if project != "" {
		limit = limits.Project
	}
	cpu := 0.0
	var mem int64
	for _, ws := range items {
		if workspacesvc.Reserved(ws) {
			cpu += ws.CPULimit
			mem += ws.MemoryLimitBytes
		}
	}
	return map[string]any{"cpu_allocated": cpu, "memory_allocated_bytes": mem, "running_workspaces": limit.Running, "running_worker_soft_limit": limit.SoftLimit, "cpu_quota": s.cfg.Limits.CPU, "memory_quota_bytes": s.cfg.Limits.Memory}, nil
}

// Reconcile never starts a workspace. Unknown activity prevents automatic stop.
func (s *Server) Reconcile(ctx context.Context) {
	items, e := s.Store.Workspaces(ctx)
	if e != nil {
		return
	}
	for i := range items {
		if s.cfg.SharedWorkspaceID != "" && !s.sharedWorkspace(items[i]) {
			continue
		}
		unlock := s.operations.Lock(items[i].ID)
		current, err := s.Store.Workspace(ctx, items[i].ID)
		if err != nil {
			unlock()
			continue
		}
		ws := &current
		if e = s.Service.Refresh(ctx, ws); e == nil {
			if ws.State == "STARTING" && ws.StartupReason == protocol.WorkspaceNetworkUnreachable {
				// Restore the saved policy before reconnecting the controller
				// and gateways. The next observation verifies worker readiness.
				if s.Service.ConfigureConnections(ctx, *ws) == nil {
					_ = s.Runtime.Reconcile(ctx, ws.ID)
				}
			}
			if ws.Ready {
				s.syncHistory(ctx, *ws, 4, time.Second)
				status, b, err := s.Runtime.Agent(ctx, ws.ID, "GET", "/v1/tasks", nil)
				if err == nil && status == 200 && len(b) <= store.WorkerMetadataResponseLimit {
					s.captureEvents(ctx, *ws, b)
					tasks := decodeObservedTasks(b, ws.ID)
					s.reportWrite("task_observation", ws.ID, s.Store.SaveObservedTasks(ctx, ws.ID, tasks))
				}
			}
			s.reconcileRetainedPreview(ctx, ws)
			if ws.State == "READY" && ws.IdleStopAt != nil && !s.now().Before(*ws.IdleStopAt) {
				_ = s.Service.Stop(ctx, ws)
			}
		}
		s.captureEvents(ctx, *ws, nil)
		s.reportWrite("reconcile", ws.ID, s.Store.Save(ctx, *ws))
		unlock()
	}
}
func (s *Server) Run(ctx context.Context) {
	var scheduler sync.WaitGroup
	scheduler.Go(func() { s.runOrchestration(ctx) })
	defer scheduler.Wait()

	s.probeServices(ctx)
	s.Reconcile(ctx)
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			tick, c := context.WithTimeout(ctx, 30*time.Second)
			s.Reconcile(tick)
			s.probeServices(tick)
			c()
		}
	}
}
func (s *Server) probeServices(ctx context.Context) {
	var wg sync.WaitGroup
	client := &http.Client{Timeout: 2 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	for name, endpoint := range s.cfg.HealthEndpoints {
		wg.Go(func() {
			req, e := http.NewRequestWithContext(ctx, "GET", endpoint, nil)
			status := "unavailable"
			reason := "HEALTH_CHECK_FAILED"
			if e == nil {
				resp, err := client.Do(req)
				if err == nil {
					// Health handlers return short bodies. Read to EOF when
					// bounded so the next probe can reuse the connection.
					_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
					resp.Body.Close()
					if resp.StatusCode == 200 {
						status = "healthy"
						reason = "PROCESS_READY"
					}
				}
			}
			s.mu.Lock()
			s.health[name] = map[string]any{"name": name, "status": status, "reason_code": reason, "observed_at": s.now()}
			s.mu.Unlock()
		})
	}
	wg.Wait()
}

// dashboardServices reads cached probes. Callers check storage availability first.
func (s *Server) dashboardServices(now time.Time) ([]map[string]any, string) {
	services := []map[string]any{{"name": "Control plane", "status": "healthy", "observed_at": now}, {"name": "Platform metadata", "status": "healthy", "observed_at": now}}
	summary := "healthy"
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, name := range []string{"Runtime controller", "Inference gateway", "Credential broker", "MCP"} {
		h, ok := s.health[name]
		if !ok {
			h = map[string]any{"name": name, "status": "unknown", "reason_code": "NOT_PROBED", "observed_at": now}
		}
		services = append(services, h)
		switch h["status"] {
		case "healthy":
		case "degraded", "unavailable", "unhealthy", "failed", "down":
			summary = "degraded"
		default:
			if summary == "healthy" {
				summary = "unknown"
			}
		}
	}
	return services, summary
}

func (s *Server) DashboardHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /dashboard-api/v1/health", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), time.Second)
		defer cancel()
		status := "degraded"
		if s.Store.DB.PingContext(ctx) == nil {
			_, status = s.dashboardServices(s.now())
		}
		shared.JSON(w, 200, map[string]string{"status": status, "version": s.cfg.Version})
	})
	mux.HandleFunc("GET /dashboard-api/v1/snapshot", func(w http.ResponseWriter, r *http.Request) {
		items, e := s.Store.Workspaces(r.Context())
		if e != nil {
			storageFailure.write(w, e)
			return
		}
		if s.cfg.SharedWorkspaceID != "" {
			selected := []shared.Workspace{}
			for _, ws := range items {
				if s.sharedWorkspace(ws) {
					ws.Shared = true
					selected = append(selected, ws)
				}
			}
			items = selected
		}
		tasks, e := s.Store.Tasks(r.Context())
		if e != nil {
			storageFailure.write(w, e)
			return
		}
		active := []shared.Task{}
		knownWorkspaces := map[string]shared.Workspace{}
		for _, ws := range items {
			knownWorkspaces[ws.ID] = ws
		}
		for _, t := range tasks {
			if shared.Active(t.State) {
				if ws := knownWorkspaces[t.WorkspaceID]; !ws.Ready || ws.State == "UNKNOWN" {
					t.State = "unknown"
				}
				active = append(active, t)
			}
		}
		now := s.now()
		observed := now
		status := "ok"
		for _, ws := range items {
			if ws.State == "UNKNOWN" {
				status = "partial"
			}
			if ws.ObservedAt != nil && ws.ObservedAt.Before(observed) {
				observed = *ws.ObservedAt
			}
		}
		usage, err := s.usage(r.Context(), items, "")
		if err != nil {
			storageFailure.write(w, err)
			return
		}
		usage["observed_at"] = observed
		usage["status"] = status
		services, summary := s.dashboardServices(now)
		serviceStatus := "ok"
		if summary != "healthy" {
			serviceStatus = "partial"
		}
		safeItems := snapshotWorkspaces(items)
		shared.JSON(w, 200, map[string]any{"schema_version": 1, "version": s.cfg.Version, "generated_at": now, "mode": "development", "workspaces": map[string]any{"observed_at": observed, "status": status, "items": safeItems}, "active_tasks": map[string]any{"observed_at": observed, "status": status, "items": active}, "usage": usage, "services": map[string]any{"observed_at": now, "status": serviceStatus, "items": services}})
	})
	return shared.RequireToken(s.cfg.DashboardReadToken, mux)
}

type workspaceCreate struct {
	ProjectAgent         bool     `json:"project_agent,omitempty"`
	Project              string   `json:"project_id"`
	ConnectionProfileID  string   `json:"connection_profile_id,omitempty"`
	ConnectionProfileIDs []string `json:"connection_profile_ids,omitempty"`
	Key                  string   `json:"idempotency_key"`
	Name                 string   `json:"name,omitempty"`
	ParentID             string   `json:"parent_id,omitempty"`
	Branch               string   `json:"branch,omitempty"`
	AgentKind            string   `json:"agent_kind,omitempty"`
	TemplateID           string   `json:"template_id,omitempty"`
}

func (s *Server) createWorkspace(ctx context.Context, actor principal, req workspaceCreate) (shared.Workspace, bool, error) {
	if req.Project == "" {
		if actor.projectID != "" {
			req.Project = actor.projectID
		} else {
			req.Project = "default"
		}
	}
	s.createMu.Lock()
	defer s.createMu.Unlock()
	if err := s.authorizeProject(ctx, actor, req.Project); err != nil {
		return shared.Workspace{}, false, err
	}
	if req.ProjectAgent {
		// Only the verified identity may select the internal allocation key.
		if req.Key != "" || req.Name != "" || req.ParentID != "" || req.Branch != "" ||
			req.AgentKind != "" || req.TemplateID != "" || req.ConnectionProfileID != "" || req.ConnectionProfileIDs != nil {
			return shared.Workspace{}, false, invalidRequest
		}
		if s.cfg.SharedWorkspaceID == "" {
			req.Key = ":project-agent"
			if owner := actor.workspaceOwner(); owner != "" {
				req.Key += ":" + owner
			}
			req.Name, req.AgentKind, req.TemplateID = "Project Agent", "codex", "development-v1"
			return s.createWorkspaceLocked(ctx, actor, req)
		}
		req.Key = "shared"
	}
	ids, err := connectionProfileIDs(req.ConnectionProfileID, req.ConnectionProfileIDs)
	if err != nil {
		return shared.Workspace{}, false, err
	}
	req.ConnectionProfileIDs = ids
	if s.cfg.SharedWorkspaceID != "" {
		if !shared.ValidKey(req.Key) {
			return shared.Workspace{}, false, shared.CodedError{Status: http.StatusBadRequest, Code: "INVALID_REQUEST"}
		}
		if req.ParentID != "" || req.Branch != "" || (req.AgentKind != "" && req.AgentKind != "t3") || (req.TemplateID != "" && req.TemplateID != "development-v1") {
			return shared.Workspace{}, false, shared.CodedError{Status: http.StatusConflict, Code: "SHARED_WORKSPACE_ONLY"}
		}
		ws, err := s.EnsureSharedWorkspace(ctx)
		if err != nil {
			return shared.Workspace{}, false, shared.CodedError{Status: http.StatusServiceUnavailable, Code: "STORAGE_UNAVAILABLE"}
		}
		if len(ids) > 0 && !slices.Equal(ids, ws.SelectedConnectionProfileIDs()) {
			return shared.Workspace{}, false, shared.CodedError{Status: http.StatusConflict, Code: "SHARED_WORKSPACE_ONLY"}
		}
		return ws, false, nil
	}
	if req.AgentKind == "" {
		req.AgentKind = "t3"
	}
	if req.TemplateID != "" && req.TemplateID != protocol.DevelopmentTemplate {
		if req.AgentKind != "codex" || protocol.TaskProvider(req.TemplateID) == "" {
			return shared.Workspace{}, false, invalidRequest
		}
		caps, err := s.Runtime.Capabilities(ctx)
		if err != nil {
			return shared.Workspace{}, false, runtimeFailure.wrap(err)
		}
		if !caps.SupportsTemplate(req.TemplateID) {
			return shared.Workspace{}, false, invalidRequest
		}
	}
	if !shared.ValidAgentKind(req.AgentKind) {
		return shared.Workspace{}, false, shared.CodedError{Status: http.StatusBadRequest, Code: "INVALID_REQUEST"}
	}
	if !shared.ValidKey(req.Key) {
		return shared.Workspace{}, false, shared.CodedError{Status: http.StatusBadRequest, Code: "INVALID_REQUEST"}
	}
	if len(req.Name) > 80 || strings.ContainsAny(req.Name, "\r\n\x00") || (req.ParentID != "" && !shared.ValidID(req.ParentID)) || (req.Branch != "" && !shared.ValidBranch(req.Branch)) {
		return shared.Workspace{}, false, shared.CodedError{Status: http.StatusBadRequest, Code: "INVALID_REQUEST"}
	}

	return s.createWorkspaceLocked(ctx, actor, req)
}

func (s *Server) postWorkspaces(w http.ResponseWriter, r *http.Request) error {
	var req workspaceCreate
	if !decodeRouteBody(w, r, &req) {
		return nil
	}
	actor := principalFrom(r)
	ws, created, err := s.createWorkspace(r.Context(), actor, req)
	if err != nil {
		return requestFailure.wrap(err)
	}
	shared.JSON(w, createStatus(created), ws)
	return nil
}

func (s *Server) getWorkspaces(w http.ResponseWriter, r *http.Request) error {
	project, ok := s.ProjectForRequest(w, r, r.URL.Query().Get("project_id"))
	if !ok {
		return nil
	}
	if r.URL.Query().Get("templates") == "1" {
		caps, err := s.Runtime.Capabilities(r.Context())
		if err != nil {
			return runtimeFailure.wrap(err)
		}
		shared.JSON(w, 200, map[string]any{"task_templates": caps.TaskTemplates})
		return nil
	}
	items, e := s.Store.Workspaces(r.Context())
	if e != nil {
		return storageFailure.wrap(e)
	}
	filtered := []shared.Workspace{}
	for i := range items {
		if items[i].ProjectAgent && items[i].AgentOwner != principalFrom(r).workspaceOwner() {
			continue
		}
		if (s.cfg.SharedWorkspaceID != "" && !s.sharedWorkspace(items[i])) || (project != "" && !s.workspaceInProject(items[i], project)) {
			continue
		}
		unlock := s.operations.Lock(items[i].ID)
		current, err := s.Store.Workspace(r.Context(), items[i].ID)
		if err != nil {
			unlock()
			continue
		}
		items[i] = current
		_ = s.Service.Refresh(r.Context(), &items[i])
		s.reportWrite("observe", items[i].ID, s.Store.Save(r.Context(), items[i]))
		items[i].Shared = s.sharedWorkspace(items[i])
		filtered = append(filtered, items[i])
		unlock()
	}
	shared.JSON(w, 200, map[string]any{"items": filtered})
	return nil
}

func (s *Server) getWorkspace(w http.ResponseWriter, r *http.Request) {
	unlock := s.operations.Lock(r.PathValue("id"))
	defer unlock()
	ws, ok := s.workspace(w, r)
	if !ok {
		return
	}
	_ = s.Service.Refresh(r.Context(), &ws)
	s.reportWrite("observe", ws.ID, s.Store.Save(r.Context(), ws))
	shared.JSON(w, 200, ws)
}

func (s *Server) getWorkspaceStartReadiness(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.workspace(w, r)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	w.Header().Set("Cache-Control", "no-store")
	shared.JSON(w, 200, s.Service.StartReadiness(ctx, ws))
}

func (s *Server) startWorkspace(ctx context.Context, ws *shared.Workspace) error {
	if err := s.Service.ResolveConnectionProfiles(ctx, ws); err != nil {
		return err
	}
	return s.Service.Start(ctx, ws)
}

func (s *Server) workspaceMutation(action func(context.Context, *shared.Workspace) error) http.HandlerFunc {
	return handleRequest(func(w http.ResponseWriter, r *http.Request) error {
		if !mutationKey(w, r) {
			return nil
		}
		unlock := s.operations.Lock(r.PathValue("id"))
		defer unlock()
		ws, ok := s.workspace(w, r)
		if !ok {
			return nil
		}
		if err := action(r.Context(), &ws); err != nil {
			return runtimeFailure.wrap(err)
		}
		shared.JSON(w, 200, ws)
		return nil
	})
}

func (s *Server) postWorkspaceTasks(w http.ResponseWriter, r *http.Request) error {
	var req struct {
		Instruction string `json:"instruction"`
		Key         string `json:"idempotency_key"`
		Provider    string `json:"provider,omitempty"`
	}
	if !decodeRouteBody(w, r, &req) {
		return nil
	}
	if !shared.ValidKey(req.Key) || req.Instruction == "" || len(req.Instruction) > 64<<10 || (req.Provider != "" && req.Provider != "codex" && req.Provider != "claude") {
		return invalidRequest
	}
	unlock := s.operations.Lock(r.PathValue("id"))
	defer unlock()
	ws, ok := s.privateWorkspace(w, r)
	if !ok {
		return nil
	}
	if ws.PersonalAgent() {
		return shared.CodedError{Status: 409, Code: "WORK_ITEM_REQUIRED"}
	}
	if err := checkTaskTemplate(ws, req.Provider); err != nil {
		return err
	}
	b, _ := json.Marshal(req)
	if e := s.Service.Start(r.Context(), &ws); e != nil {
		return runtimeFailure.wrap(e)
	}
	s.forward(w, r, ws.ID, "POST", "/v1/tasks", b, true)
	return nil
}

func (s *Server) getWorkspaceTask(w http.ResponseWriter, r *http.Request) {
	s.taskRoute(w, r, "", false)
}

func (s *Server) getWorkspaceTaskResult(w http.ResponseWriter, r *http.Request) {
	s.taskRoute(w, r, "/result", false)
}

func (s *Server) postWorkspaceTaskCancel(w http.ResponseWriter, r *http.Request) {
	s.taskRoute(w, r, "/cancel", true)
}

func (s *Server) getUsage(w http.ResponseWriter, r *http.Request) error {
	items, e := s.Store.Workspaces(r.Context())
	if e != nil {
		return storageFailure.wrap(e)
	}
	project, ok := s.ProjectForRequest(w, r, r.URL.Query().Get("project_id"))
	if !ok {
		return nil
	}
	filtered := []shared.Workspace{}
	for _, ws := range items {
		if project == "" || project == ws.ProjectID {
			filtered = append(filtered, ws)
		}
	}
	usage, err := s.usage(r.Context(), filtered, project)
	if err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, usage)
	return nil
}

func (s *Server) createWorkspaceLocked(ctx context.Context, actor principal, req workspaceCreate) (shared.Workspace, bool, error) {
	old, e := s.Store.ByProjectKey(ctx, req.Project, req.Key)
	if e == nil {
		return existingWorkspace(actor, req, old)
	}
	if e != store.ErrNotFound {
		return shared.Workspace{}, false, shared.CodedError{Status: http.StatusServiceUnavailable, Code: "STORAGE_UNAVAILABLE"}
	}
	now := s.now()
	ws := shared.Workspace{ID: shared.NewID("ws_"), ProjectID: req.Project, HomeID: shared.NewID("home_"), AgentKind: req.AgentKind, TemplateID: req.TemplateID, State: "STOPPED", CreatedAt: now, UpdatedAt: now, RuntimeType: "docker", IsolationStatus: "unverified", NetworkStatus: "unverified", CPULimit: 1, MemoryLimitBytes: s.cfg.WorkspaceMemory}
	if err := s.selectConnectionProfiles(ctx, actor, &ws, req.ConnectionProfileIDs); err != nil {
		return shared.Workspace{}, false, err
	}
	if req.ParentID != "" {
		unlock := s.operations.Lock(req.ParentID)
		defer unlock()
		parent, err := s.Store.Workspace(ctx, req.ParentID)
		if err != nil || parent.ProjectID != req.Project || !privateChatTarget(actor, parent) {
			return shared.Workspace{}, false, shared.CodedError{Status: http.StatusNotFound, Code: "NOT_FOUND_OR_FORBIDDEN"}
		}
		if req.Branch == "" {
			return shared.Workspace{}, false, shared.CodedError{Status: http.StatusBadRequest, Code: "BRANCH_REQUIRED"}
		}
		if err = s.Service.Start(ctx, &parent); err != nil {
			return shared.Workspace{}, false, runtimeFailure.wrap(err)
		}
		if parent.State != "READY" || parent.ActiveRuns > 0 || parent.BackgroundJobs > 0 {
			return shared.Workspace{}, false, shared.CodedError{Status: http.StatusConflict, Code: "WORKSPACE_BUSY"}
		}
	}
	ws.ProjectAgent = req.ProjectAgent
	ws.AgentOwner = actor.workspaceOwner()
	ws.Name, ws.ParentID, ws.Branch = req.Name, req.ParentID, req.Branch
	if err := s.Store.CreateLimited(ctx, ws, req.Key, s.cfg.Limits); err != nil {
		if old, readErr := s.Store.ByProjectKey(ctx, req.Project, req.Key); readErr == nil {
			return existingWorkspace(actor, req, old)
		}
		return shared.Workspace{}, false, err
	}
	return ws, true, nil
}

func existingWorkspace(actor principal, req workspaceCreate, old shared.Workspace) (shared.Workspace, bool, error) {
	if old.ProjectID != req.Project || !privateChatTarget(actor, old) {
		return shared.Workspace{}, false, shared.CodedError{Status: http.StatusNotFound, Code: "NOT_FOUND_OR_FORBIDDEN"}
	}
	// Settings can change independently of the project binding.
	if req.ProjectAgent && old.ProjectAgent {
		return old, false, nil
	}
	if old.Name != req.Name || old.ParentID != req.ParentID || old.Branch != req.Branch || old.AgentKind != req.AgentKind || old.TemplateID != req.TemplateID || !slices.Equal(old.SelectedConnectionProfileIDs(), req.ConnectionProfileIDs) {
		return shared.Workspace{}, false, shared.CodedError{Status: http.StatusConflict, Code: "IDEMPOTENCY_CONFLICT"}
	}
	return old, false, nil
}

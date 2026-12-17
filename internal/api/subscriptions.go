package api

import (
	"context"
	"crypto/subtle"

	"errors"
	"net/http"
	"strings"

	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"agent-workbench/internal/subscriptions"
)

const subscriptionUserHeader = "X-Workbench-Subscription-User"

func (p principal) subscriptionOwner() string {
	if p.localOperator {
		return shared.SubscriptionIdentity("local", "operator")
	}
	return p.human.ID
}

func (s *Server) subscriptionUser(w http.ResponseWriter, r *http.Request) string {
	p := principalFrom(r)
	if owner := p.subscriptionOwner(); owner != "" {
		return owner
	}
	if !s.admin(w, r) {
		return ""
	}
	user := r.Header.Get(subscriptionUserHeader)
	if !strings.HasPrefix(user, "user_") || !shared.ValidID(user) {
		shared.Error(w, 401, "AUTH_IDENTITY_UNAVAILABLE")
		return ""
	}
	return user
}
func (s *Server) registerSubscriptions(mux *shared.ManagementMux) {
	s.registerAgentSubscriptions(mux)
	for action, route := range map[string]shared.ManagementRoute{"load": shared.PostWorkspaceSubscriptionLoad, "unload": shared.PostWorkspaceSubscriptionUnload} {
		route.Register(mux, s.subscriptionsAction(action))
	}
}

// Only the inference gateway's separate service credential can resolve a
// worker binding. This route is absent from the browser and project MCP surface.
func (s *Server) SubscriptionResolverHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /internal/subscriptions/resolve", s.resolveSubscription)
	return mux
}

func (s *Server) resolveSubscription(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	got := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ") || s.cfg.SubscriptionGatewayToken == "" || subtle.ConstantTimeCompare([]byte(got), []byte(s.cfg.SubscriptionGatewayToken)) != 1 {
		shared.Error(w, 401, "UNAUTHORIZED")
		return
	}
	var input struct {
		WorkspaceID string `json:"workspace_id"`
		Provider    string `json:"provider"`
		Grant       string `json:"grant"`
	}
	if !shared.Decode(w, r, &input, 4096) {
		return
	}
	if input.Provider == "" {
		input.Provider = "codex"
	}
	if !subscriptions.ValidProvider(input.Provider) || !shared.ValidID(input.WorkspaceID) {
		requestFailure.write(w, invalidRequest)
		return
	}
	workspace, err := s.Store.Workspace(r.Context(), input.WorkspaceID)
	if err != nil {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return
	}
	if input.Grant == "" || strings.ContainsAny(input.Grant, " \r\n\t") || s.cfg.VerifySubscriptionGrant == nil ||
		!s.cfg.VerifySubscriptionGrant(r.Context(), input.Grant, input.WorkspaceID, workspace.ProjectID) {
		shared.Error(w, 401, "UNAUTHORIZED")
		return
	}
	c, err := s.workerSubscription(r.Context(), workspace, input.Provider)
	if errors.Is(err, subscriptions.ErrRefreshUnavailable) {
		workFailure.write(w, err)
		return
	}
	if err != nil {
		shared.Error(w, 503, "PROVIDER_LOGIN_REQUIRED")
		return
	}
	// Explicit gateway wire fields keep rotation credentials controlplane-only.
	shared.JSON(w, 200, map[string]any{"access_token": c.AccessToken, "account_id": c.AccountID, "expires_at": c.ExpiresAt, "mode": c.Mode, "proxy_origin": c.ProxyOrigin, "login_id": c.LoginID})
}

// Automatic agents resolve only their owner's default through the gateway.
// No credential or lasting account binding is installed on the agent.
func (s *Server) workerAccount(ctx context.Context, ws shared.Workspace, provider string) (string, error) {
	if ws.AgentOwner == "" {
		return "", subscriptionRequired
	}
	if ws.ProjectAgent {
		defaults, err := s.Store.AgentSubscriptionDefaults(ctx, ws.AgentOwner)
		if err != nil {
			return "", err
		}
		if defaults[provider] == "" {
			return "", subscriptionRequired
		}
		return defaults[provider], nil
	}
	owner, id, err := s.Store.WorkerAgentSubscription(ctx, ws.ID, provider)
	if err != nil {
		return "", err
	}
	if owner != ws.AgentOwner {
		return "", subscriptionRequired
	}
	return id, nil
}

func (s *Server) workerSubscription(ctx context.Context, ws shared.Workspace, provider string) (subscriptions.Credential, error) {
	id, err := s.workerAccount(ctx, ws, provider)
	if err != nil {
		return subscriptions.Credential{}, err
	}
	c, err := s.validSubscription(ctx, ws.AgentOwner, id, provider)
	if err != nil {
		return subscriptions.Credential{}, err
	}
	// A refresh may outlive a switch, deletion or revocation.
	if current, err := s.workerAccount(ctx, ws, provider); err != nil || current != id {
		return subscriptions.Credential{}, subscriptionRequired
	}
	return c, nil
}

var subscriptionRequired = shared.CodedError{Status: http.StatusConflict, Code: "PROVIDER_LOGIN_REQUIRED"}
var agentSelectionRequired = shared.CodedError{Status: http.StatusConflict, Code: "AGENT_SELECTION_REQUIRED"}

func checkTaskTemplate(ws shared.Workspace, provider string) error {
	want := protocol.TaskProvider(ws.TemplateID)
	if want != "" && provider != "" && provider != want {
		return shared.CodedError{Status: http.StatusConflict, Code: "AGENT_PROTOCOL_UNAVAILABLE"}
	}
	return nil
}

func (s *Server) prepareTaskSubscription(r *http.Request, ws shared.Workspace, provider string) error {
	if err := checkTaskTemplate(ws, provider); err != nil {
		return err
	}
	if provider == "" && !s.cfg.RequireAgentSelection {
		provider = protocol.TaskProvider(ws.TemplateID)
	}
	return s.prepareWorkSubscription(r, ws.ID, provider)
}

// Authorize the caller before touching any saved account, including on retries.
func (s *Server) prepareWorkSubscription(r *http.Request, workspace, provider string) error {
	if provider == "" {
		if s.cfg.RequireAgentSelection {
			return agentSelectionRequired
		}
		provider = s.cfg.DefaultWorkProvider
	}
	if provider == "" || s.cfg.SubscriptionGatewayToken == "" || workspace == "" {
		return nil
	}
	if provider == "hermes" {
		provider = "codex"
	}
	ctx := r.Context()
	owner := principalFrom(r).subscriptionOwner()
	ws, err := s.Store.Workspace(ctx, workspace)
	if err != nil || owner == "" || ws.AgentOwner != owner {
		return subscriptionRequired
	}
	if _, err := s.workerSubscription(ctx, ws, provider); !errors.Is(err, store.ErrNotFound) {
		return err
	}
	// Explicitly created private workers still support manual account selection.
	defaults, err := s.Store.AgentSubscriptionDefaults(ctx, owner)
	if err != nil {
		return err
	}
	id := defaults[provider]
	if id == "" {
		return subscriptionRequired
	}
	if _, err = s.validSubscription(ctx, owner, id, provider); err != nil {
		return err
	}
	if err = s.Store.LoadDefaultAgentSubscription(ctx, owner, id, provider, workspace); err != nil {
		return err
	}
	if _, err = s.workerSubscription(ctx, ws, provider); err != nil {
		return err
	}
	return nil
}

func (s *Server) subscriptionsAction(action string) http.HandlerFunc {
	return handleRequest(func(w http.ResponseWriter, r *http.Request) error {
		owner := s.subscriptionUser(w, r)
		if owner == "" {
			return nil
		}
		unlock := s.operations.Lock("subscription:" + owner)
		defer unlock()
		unlockWorker := s.operations.Lock(r.PathValue("id"))
		defer unlockWorker()
		ws, ok := s.workspace(w, r)
		if !ok {
			return nil
		}
		if action == "load" && (ws.ProjectAgent || ws.AgentOwner != owner) {
			shared.Error(w, 409, "PERSONAL_WORKER_REQUIRED")
			return nil
		}
		var input struct {
			ID       string `json:"subscription_id"`
			Provider string `json:"provider"`
		}
		if !decodeRouteBody(w, r, &input) {
			return nil
		}
		if input.ID == "" {
			input.ID = "default"
		}
		if !shared.ValidID(input.ID) || (input.Provider != "" && !subscriptions.ValidProvider(input.Provider)) {
			return invalidRequest
		}
		if action == "unload" {
			if input.Provider == "" {
				input.Provider = "codex"
			}
			if ws.AgentKind == "hermes" && input.Provider != "codex" {
				shared.Error(w, 409, "PROVIDER_NOT_CONFIGURED")
				return nil
			}
			if err := s.Store.UnloadAgentSubscription(r.Context(), owner, input.Provider, ws.ID); err != nil {
				return storageFailure.wrap(err)
			}
		} else {
			if s.cfg.SubscriptionGatewayToken == "" {
				shared.Error(w, 503, "SUBSCRIPTION_NOT_CONFIGURED")
				return nil
			}
			saved, err := s.Store.AgentSubscription(r.Context(), owner, input.ID)
			if err != nil {
				shared.Error(w, 409, "PROVIDER_LOGIN_REQUIRED")
				return nil
			}
			if input.Provider != "" && input.Provider != saved.Provider {
				return invalidRequest
			}
			if (ws.AgentKind == "hermes" && saved.Provider != "codex") || checkTaskTemplate(ws, saved.Provider) != nil {
				shared.Error(w, 409, "PROVIDER_NOT_CONFIGURED")
				return nil
			}
			_, err = s.validSubscription(r.Context(), owner, saved.ID, saved.Provider)
			if err != nil {
				return workFailure.wrap(err)
			}
			if err = s.Store.LoadAgentSubscription(r.Context(), owner, saved.ID, saved.Provider, ws.ID); err != nil {
				if errors.Is(err, store.ErrSubscriptionInUse) {
					shared.Error(w, 409, "SUBSCRIPTION_IN_USE")
				} else {
					storageFailure.write(w, err)
				}
				return nil
			}
		}
		shared.JSON(w, 200, map[string]bool{"loaded": action == "load"})
		return nil

	})
}

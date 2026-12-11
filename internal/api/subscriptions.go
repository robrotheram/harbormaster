package api

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"errors"
	"net/http"
	"strings"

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
	p, _ := r.Context().Value(principalKey{}).(principal)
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
		route.Register(mux, func(w http.ResponseWriter, r *http.Request) {
			owner := s.subscriptionUser(w, r)
			if owner == "" {
				return
			}
			unlock := s.operations.Lock("subscription:" + owner)
			defer unlock()
			unlockWorker := s.operations.Lock(r.PathValue("id"))
			defer unlockWorker()
			ws, ok := s.workspace(w, r)
			if !ok {
				return
			}
			var input struct {
				ID       string `json:"subscription_id"`
				Provider string `json:"provider"`
			}
			if !decodeRouteBody(w, r, &input) {
				return
			}
			if input.ID == "" {
				input.ID = "default"
			}
			if !shared.ValidID(input.ID) || (input.Provider != "" && !subscriptions.ValidProvider(input.Provider)) {
				shared.Error(w, 400, "INVALID_REQUEST")
				return
			}
			if action == "unload" {
				if input.Provider == "" {
					input.Provider = "codex"
				}
				if ws.AgentKind == "hermes" && input.Provider != "codex" {
					shared.Error(w, 409, "PROVIDER_NOT_CONFIGURED")
					return
				}
				if err := s.Store.UnloadAgentSubscription(r.Context(), owner, input.Provider, ws.ID); err != nil {
					shared.Error(w, 503, "STORAGE_UNAVAILABLE")
					return
				}
			} else {
				if s.cfg.SubscriptionGatewayToken == "" {
					shared.Error(w, 503, "SUBSCRIPTION_NOT_CONFIGURED")
					return
				}
				saved, err := s.Store.AgentSubscription(r.Context(), owner, input.ID)
				if err != nil {
					shared.Error(w, 409, "PROVIDER_LOGIN_REQUIRED")
					return
				}
				if input.Provider != "" && input.Provider != saved.Provider {
					shared.Error(w, 400, "INVALID_REQUEST")
					return
				}
				if ws.AgentKind == "hermes" && saved.Provider != "codex" {
					shared.Error(w, 409, "PROVIDER_NOT_CONFIGURED")
					return
				}
				_, err = s.validSubscription(r.Context(), owner, saved.ID, saved.Provider)
				if err != nil {
					workError(w, err)
					return
				}
				if err = s.Store.LoadAgentSubscription(r.Context(), owner, saved.ID, saved.Provider, ws.ID); err != nil {
					if errors.Is(err, store.ErrSubscriptionInUse) {
						shared.Error(w, 409, "SUBSCRIPTION_IN_USE")
					} else {
						shared.Error(w, 503, "STORAGE_UNAVAILABLE")
					}
					return
				}
			}
			shared.JSON(w, 200, map[string]bool{"loaded": action == "load"})
		})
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
		shared.Error(w, 400, "INVALID_REQUEST")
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
	c, err := s.workerSubscription(r.Context(), input.WorkspaceID, input.Provider)
	if errors.Is(err, subscriptions.ErrRefreshUnavailable) {
		workError(w, err)
		return
	}
	if err != nil {
		shared.Error(w, 503, "PROVIDER_LOGIN_REQUIRED")
		return
	}
	// Explicit gateway wire fields keep rotation credentials controlplane-only.
	shared.JSON(w, 200, map[string]any{"access_token": c.AccessToken, "account_id": c.AccountID, "expires_at": c.ExpiresAt, "mode": c.Mode, "proxy_origin": c.ProxyOrigin, "login_id": c.LoginID})
}

func (s *Server) workerSubscription(ctx context.Context, workspace, provider string) (subscriptions.Credential, error) {
	owner, id, err := s.Store.WorkerAgentSubscription(ctx, workspace, provider)
	if err != nil {
		return subscriptions.Credential{}, err
	}
	c, err := s.validSubscription(ctx, owner, id, provider)
	if err != nil || c.LoginID == "" {
		return c, err
	}
	// A refresh can outlive an unload or switch. Check the binding again before
	// returning a renewable login to the gateway.
	boundOwner, boundID, err := s.Store.WorkerAgentSubscription(ctx, workspace, provider)
	if err != nil || boundOwner != owner || boundID != id {
		return subscriptions.Credential{}, subscriptionRequired
	}
	return c, nil
}

var subscriptionRequired = shared.CodedError{Status: http.StatusConflict, Code: "PROVIDER_LOGIN_REQUIRED"}
var agentSelectionRequired = shared.CodedError{Status: http.StatusConflict, Code: "AGENT_SELECTION_REQUIRED"}

// An explicit worker binding wins. A personal default only fills an empty slot
// during an authorized human run, so background work never borrows a credential.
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
	if _, err := s.workerSubscription(ctx, workspace, provider); err == nil {
		return nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		if errors.Is(err, subscriptionRequired) {
			return subscriptionRequired
		}
		return err
	}
	actor, _ := ctx.Value(principalKey{}).(principal)
	owner := actor.subscriptionOwner()
	if owner == "" {
		return subscriptionRequired
	}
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
	if _, err = s.workerSubscription(ctx, workspace, provider); err != nil {
		return err
	}
	return nil
}

package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"agent-workbench/internal/subscriptions"
)

func (s *Server) registerAgentSubscriptions(mux *shared.ManagementMux) {
	shared.GetSubscriptions.Register(mux, handleRequest(s.getSubscriptions))

	shared.PostSubscriptions.Register(mux, s.saveSubscription)
	shared.PostSubscription.Register(mux, s.saveSubscription)
	shared.PostSubscriptionDelete.Register(mux, handleRequest(s.postSubscriptionDelete))
}

func (s *Server) getSubscriptions(w http.ResponseWriter, r *http.Request) error {
	owner := s.subscriptionUser(w, r)
	if owner == "" {
		return nil
	}
	w.Header().Set("Cache-Control", "no-store")
	saved, err := s.Store.AgentSubscriptions(r.Context(), owner)
	if err != nil {
		return storageFailure.wrap(err)
	}
	defaults, err := s.Store.AgentSubscriptionDefaults(r.Context(), owner)
	if err != nil {
		return storageFailure.wrap(err)
	}
	items := []map[string]any{}
	for _, v := range saved {
		c, err := s.openSubscription(owner, v.ID, v.Credential)
		if err != nil {
			shared.Error(w, 503, "CREDENTIAL_UNAVAILABLE")
			return nil
		}
		workers, err := s.Store.AgentSubscriptionWorkers(r.Context(), owner, v.ID)
		if err != nil {
			return storageFailure.wrap(err)
		}
		items = append(items, map[string]any{"id": v.ID, "name": v.Name, "provider": v.Provider, "mode": c.Mode, "proxy_origin": c.ProxyOrigin, "account_id": c.AccountID, "expires_at": c.ExpiresAt, "auto_renew": c.LoginID != "", "expired": c.RefreshToken == "" && c.Expired(s.now()), "workers": workers, "default": defaults[v.Provider] == v.ID})
	}
	shared.JSON(w, 200, map[string]any{"items": items})
	return nil
}

func (s *Server) postSubscriptionDelete(w http.ResponseWriter, r *http.Request) error {
	owner := s.subscriptionUser(w, r)
	if owner == "" {
		return nil
	}
	id := r.PathValue("subscription")
	if !shared.ValidID(id) {
		return invalidRequest
	}
	unlock := s.operations.Lock("subscription:" + owner)
	defer unlock()
	err := s.Store.DeleteAgentSubscription(r.Context(), owner, id)
	if errors.Is(err, store.ErrNotFound) {
		shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
		return nil
	}
	if err != nil {
		return storageFailure.wrap(err)
	}
	shared.JSON(w, 200, map[string]bool{"deleted": true})
	return nil
}

func (s *Server) saveSubscription(w http.ResponseWriter, r *http.Request) {
	owner := s.subscriptionUser(w, r)
	if owner == "" {
		return
	}
	var input subscriptionSettings
	if !decodeRouteBody(w, r, &input) {
		return
	}
	unlock := s.operations.Lock("subscription:" + owner)
	defer unlock()
	id := r.PathValue("subscription")
	create := id == ""
	var v store.AgentSubscription
	if create {
		if !subscriptions.ValidProvider(input.Provider) {
			requestFailure.write(w, invalidRequest)
			return
		}
		saved, err := s.Store.AgentSubscriptions(r.Context(), owner)
		if err != nil {
			storageFailure.write(w, err)
			return
		}
		if len(saved) >= 50 {
			shared.Error(w, 409, "SUBSCRIPTION_LIMIT_REACHED")
			return
		}
		v = store.AgentSubscription{ID: shared.NewID("sub_"), Provider: input.Provider}
	} else {
		if !shared.ValidID(id) {
			requestFailure.write(w, invalidRequest)
			return
		}
		var err error
		v, err = s.Store.AgentSubscription(r.Context(), owner, id)
		if errors.Is(err, store.ErrNotFound) {
			shared.Error(w, 404, "NOT_FOUND_OR_FORBIDDEN")
			return
		}
		if err != nil {
			storageFailure.write(w, err)
			return
		}
		if input.Provider != "" && input.Provider != v.Provider {
			requestFailure.write(w, invalidRequest)
			return
		}
	}
	s.updateSubscriptionSettings(w, r, owner, v, input, create)
}

type subscriptionSettings struct {
	Name     string          `json:"name"`
	Provider string          `json:"provider"`
	Auth     json.RawMessage `json:"auth"`
	Default  *bool           `json:"default,omitempty"`
}

func (s *Server) updateSubscriptionSettings(w http.ResponseWriter, r *http.Request, owner string, v store.AgentSubscription, input subscriptionSettings, create bool) {
	if input.Default != nil {
		if create || input.Name != "" || len(input.Auth) != 0 {
			requestFailure.write(w, invalidRequest)
			return
		}
		if *input.Default {
			_, err := s.validSubscription(r.Context(), owner, v.ID, v.Provider)
			if err != nil {
				workFailure.write(w, err)
				return
			}
		}
		if err := s.Store.SetAgentSubscriptionDefault(r.Context(), owner, v, *input.Default); err != nil {
			storageFailure.write(w, err)
			return
		}
		shared.JSON(w, 200, map[string]bool{"default": *input.Default})
		return
	}
	input.Name = strings.TrimSpace(input.Name)
	if len(input.Name) == 0 || len(input.Name) > 80 || strings.ContainsFunc(input.Name, unicode.IsControl) {
		requestFailure.write(w, invalidRequest)
		return
	}
	v.Name = input.Name
	v.Credential = "" // A rename must preserve the latest rotated credential.
	if create || len(input.Auth) > 0 {
		c, err := subscriptions.ParseProvider(v.Provider, input.Auth, s.now())
		if err != nil {
			shared.Error(w, 400, "SUBSCRIPTION_INVALID")
			return
		}
		v.Credential, err = s.sealSubscription(owner, v.ID, c)
		if err != nil {
			shared.Error(w, 503, "CREDENTIAL_UNAVAILABLE")
			return
		}
	}
	if err := s.Store.SaveAgentSubscription(r.Context(), owner, v, create); err != nil {
		storageFailure.write(w, err)
		return
	}
	shared.JSON(w, 200, map[string]any{"id": v.ID, "saved": true})
}

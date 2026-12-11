package api

import (
	"context"
	"errors"
	"time"

	"agent-workbench/internal/subscriptions"
)

func (s *Server) validSubscription(ctx context.Context, owner, id, provider string) (subscriptions.Credential, error) {
	// The encrypted lease coordinates control planes sharing a database.
	for {
		saved, err := s.Store.AgentSubscription(ctx, owner, id)
		if err != nil || saved.Provider != provider {
			return subscriptions.Credential{}, subscriptionRequired
		}
		c, err := s.openSubscription(owner, id, saved.Credential)
		if err != nil {
			return subscriptions.Credential{}, subscriptionRequired
		}
		now := s.now()
		// Renew early enough to finish a ten-minute gateway request.
		if c.RefreshToken == "" || c.ExpiresAt > now.Add(11*time.Minute).Unix() {
			if c.Expired(now) {
				return subscriptions.Credential{}, subscriptionRequired
			}
			return c, nil
		}
		if c.RetryAfter > now.Unix() {
			if c.Expired(now) {
				return subscriptions.Credential{}, subscriptions.ErrRefreshUnavailable
			}
			return c, nil
		}
		if c.RefreshLeaseUntil > now.Unix() {
			if !c.Expired(now) {
				return c, nil
			}
			select {
			case <-ctx.Done():
				return subscriptions.Credential{}, ctx.Err()
			case <-time.After(100 * time.Millisecond):
				continue
			}
		}
		c.RefreshLeaseUntil = now.Add(10 * time.Second).Unix()
		lease, err := s.sealSubscription(owner, id, c)
		if err != nil {
			return subscriptions.Credential{}, err
		}
		claimed, err := s.Store.SwapAgentCredential(ctx, owner, id, saved.Credential, lease)
		if err != nil {
			return subscriptions.Credential{}, err
		}
		if !claimed {
			continue
		}
		// Once the provider rotates a token, persist it even if the caller goes away.
		refreshCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 6*time.Second)
		next, refreshErr := s.refreshCodex(refreshCtx, c, now)
		if refreshErr != nil {
			next = failedRefresh(c, refreshErr, now)
		}
		sealed, err := s.sealSubscription(owner, id, next)
		var swapped bool
		if err == nil {
			swapped, err = s.Store.SwapAgentCredential(refreshCtx, owner, id, lease, sealed)
		}
		cancel()
		if err != nil {
			return subscriptions.Credential{}, err
		}
		if !swapped {
			continue
		}
		if next.Expired(s.now()) {
			if refreshErr != nil && !errors.Is(refreshErr, subscriptions.ErrInvalid) {
				return subscriptions.Credential{}, refreshErr
			}
			return subscriptions.Credential{}, subscriptionRequired
		}
		return next, nil
	}
}

func failedRefresh(c subscriptions.Credential, refreshErr error, now time.Time) subscriptions.Credential {
	next := c
	next.RefreshLeaseUntil = 0
	if errors.Is(refreshErr, subscriptions.ErrInvalid) {
		next.RefreshToken = ""
		next.ExpiresAt = 0
	} else {
		next.RetryAfter = now.Add(30 * time.Second).Unix()
	}
	return next
}

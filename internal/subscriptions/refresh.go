package subscriptions

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"time"

	"agent-workbench/internal/shared"
)

var ErrRefreshUnavailable = &shared.CodedError{Status: http.StatusServiceUnavailable, Code: "PROVIDER_REFRESH_UNAVAILABLE"}

// RefreshCodex exchanges a dedicated native Codex login. Neither redirects nor
// fields from an imported file may choose the destination of a refresh token.
func RefreshCodex(ctx context.Context, c Credential, now time.Time) (Credential, error) {
	client := &http.Client{Timeout: 3 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return refreshCodex(ctx, client, c, now)
}

func refreshCodex(ctx context.Context, client *http.Client, c Credential, now time.Time) (Credential, error) {
	body, err := json.Marshal(map[string]string{
		"client_id":     "app_EMoamEEZ73f0CkXaXp7hrann",
		"grant_type":    "refresh_token",
		"refresh_token": c.RefreshToken,
	})
	if err != nil {
		return Credential{}, ErrInvalid
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://auth.openai.com/oauth/token", bytes.NewReader(body))
	if err != nil {
		return Credential{}, ErrInvalid
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return Credential{}, ErrRefreshUnavailable
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, (64<<10)+1))
	if err != nil || len(data) > 64<<10 {
		return Credential{}, ErrRefreshUnavailable
	}
	if resp.StatusCode != http.StatusOK {
		var failure struct{ Error json.RawMessage }
		var code string
		if json.Unmarshal(data, &failure) == nil && json.Unmarshal(failure.Error, &code) != nil {
			var detail struct{ Code string }
			if json.Unmarshal(failure.Error, &detail) == nil {
				code = detail.Code
			}
		}
		if resp.StatusCode == http.StatusUnauthorized || (resp.StatusCode == http.StatusBadRequest && (code == "invalid_grant" || code == "refresh_token_expired" || code == "refresh_token_reused" || code == "refresh_token_invalidated")) {
			return Credential{}, ErrInvalid
		}
		return Credential{}, ErrRefreshUnavailable
	}
	var result struct {
		Access  string  `json:"access_token"`
		Refresh *string `json:"refresh_token"`
	}
	if json.Unmarshal(data, &result) != nil {
		return Credential{}, ErrRefreshUnavailable
	}
	c.AccessToken = result.Access
	if result.Refresh != nil {
		if !validToken(*result.Refresh) {
			return Credential{}, ErrInvalid
		}
		c.RefreshToken = *result.Refresh
	}
	c.RefreshLeaseUntil = 0
	c.RetryAfter = 0
	return validateCodex(c, now)
}

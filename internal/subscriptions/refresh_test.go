package subscriptions

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

type oauthTransport func(*http.Request) (*http.Response, error)

func (f oauthTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestRefreshCodexExchange(t *testing.T) {
	now := time.Now()
	claims := fmt.Sprintf(`{"exp":%d,"https://api.openai.com/auth":{"chatgpt_account_id":"account"}}`, now.Add(time.Hour).Unix())
	token := "h." + base64.RawURLEncoding.EncodeToString([]byte(claims)) + ".s"
	c := Credential{AccountID: "account", RefreshToken: "refresh", LoginID: "dedicated"}
	for _, tc := range []struct {
		name          string
		status        int
		body, rotated string
		want          error
	}{
		{"rotation", 200, `{"access_token":"` + token + `","refresh_token":"next"}`, "next", nil},
		{"retained", 200, `{"access_token":"` + token + `"}`, "refresh", nil},
		{"revoked", 400, `{"error":{"code":"refresh_token_invalidated"}}`, "", ErrInvalid},
		{"invalid grant", 400, `{"error":"invalid_grant"}`, "", ErrInvalid},
		{"outage", 503, `unavailable`, "", ErrRefreshUnavailable},
		{"malformed", 200, `{}`, "", ErrInvalid},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client := &http.Client{Transport: oauthTransport(func(req *http.Request) (*http.Response, error) {
				var grant map[string]string
				if req.URL.String() != "https://auth.openai.com/oauth/token" || req.Method != "POST" || json.NewDecoder(req.Body).Decode(&grant) != nil || grant["refresh_token"] != "refresh" || grant["grant_type"] != "refresh_token" || grant["client_id"] == "" {
					t.Fatal("wrong refresh exchange")
				}
				return &http.Response{StatusCode: tc.status, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
			})}
			got, err := refreshCodex(context.Background(), client, c, now)
			if !errors.Is(err, tc.want) || (err == nil && (got.RefreshToken != tc.rotated || got.LoginID != c.LoginID || got.ExpiresAt != now.Add(time.Hour).Unix())) {
				t.Fatal("unexpected refresh result", err)
			}
		})
	}
}

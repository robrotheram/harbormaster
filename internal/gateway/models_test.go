package gateway

import (
	"agent-workbench/internal/shared"
	"agent-workbench/internal/testutil"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestModelCatalogUsesWorkspaceAuthorization(t *testing.T) {
	raw, err := os.ReadFile("../../workspace/package-lock.json")
	if err != nil {
		t.Fatal(err)
	}
	var tools struct {
		Packages map[string]struct {
			Version string `json:"version"`
		} `json:"packages"`
	}
	if err := json.Unmarshal(raw, &tools); err != nil {
		t.Fatal(err)
	}
	version := tools.Packages["node_modules/@openai/codex"].Version
	if version == "" {
		t.Fatal("missing workspace Codex version")
	}
	c := Config{Mode: "fixture", Models: []string{"fixture"}, Subscriptions: &SubscriptionConfig{UserAccounts: true, Providers: map[string]SubscriptionProvider{"codex": {Models: []string{"configured-model"}, DiscoverModels: true, Network: NetworkPolicy{AllowedCIDRs: []string{"203.0.113.7/32"}}}, "claude": {Models: []string{"unavailable-model"}, Network: NetworkPolicy{AllowedCIDRs: []string{"203.0.113.8/32"}}}}}, Verify: func(_ context.Context, token, audience string) (Identity, error) {
		if token != "workspace-grant" || audience != "inference" {
			return Identity{}, ErrDenied
		}
		return Identity{PrincipalID: "alice", ProjectID: "default", WorkspaceID: "ws_one"}, nil
	}, ResolveSubscription: func(_ context.Context, workspace, provider, _ string) (subscriptionCredential, error) {
		if workspace != "ws_one" {
			t.Fatalf("wrong workspace: %s", workspace)
		}
		expiry := time.Now().Add(time.Hour).Unix()
		if provider == "claude" {
			expiry = time.Now().Add(-time.Hour).Unix()
		}
		return subscriptionCredential{AccessToken: "secret-never-exposed", AccountID: "test-account", ExpiresAt: expiry}, nil
	}}
	c.subscriptionHTTP = &http.Client{Transport: testutil.RoundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.Method != "GET" || r.URL.Scheme != "https" || r.URL.Host != "chatgpt.com" || r.URL.Path != "/backend-api/codex/models" || len(r.URL.Query()) != 1 || len(r.URL.Query()["client_version"]) != 1 || r.Header.Get("ChatGPT-Account-Id") != "test-account" {
			t.Fatal("unexpected discovery request", r.Method, r.URL)
		}
		if got := r.URL.Query().Get("client_version"); got != version {
			t.Fatalf("model discovery used Codex %q, workspace installs %q", got, version)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"models":[{"slug":"discovered-model","visibility":"list","supported_reasoning_levels":[{"effort":"high"}]},{"slug":"hidden-model","visibility":"hide"}]}`))}, nil
	})}
	h, err := NewHandler(c)
	if err != nil {
		t.Fatal(err)
	}
	for _, token := range []string{"invalid", "workspace-grant"} {
		r := httptest.NewRequest("GET", "/v1/models", nil)
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if token == "invalid" {
			if w.Code != 401 {
				t.Fatal(w.Code)
			}
			continue
		}
		var catalog shared.AgentModels
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &catalog) != nil {
			t.Fatal(w.Code, w.Body.String())
		}
		if len(catalog.Items) != 2 || catalog.Items[1].Model != "discovered-model" || strings.Join(catalog.ReasoningEfforts["codex/discovered-model"], ",") != "high" || catalog.Items[0].Model != "configured-model" || catalog.Items[0].Provider != "codex" {
			t.Fatal(catalog)
		}
		if strings.Contains(w.Body.String(), "secret") || !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
			t.Fatal("credential/cache boundary")
		}
	}
}

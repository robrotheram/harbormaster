package api

import (
	"agent-workbench/internal/store"
	"agent-workbench/internal/subscriptions"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"agent-workbench/internal/shared"
)

func TestMultipleSubscriptionsArePrivateAndProviderScoped(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	s.cfg.CredentialKeys = CredentialKeys{
		Active: "test-key",
		Keys:   map[string]string{"test-key": strings.Repeat("k", 32)},
	}
	s.cfg.SubscriptionGatewayToken = "gateway-only"
	s.cfg.VerifySubscriptionGrant = func(_ context.Context, grant, _, _ string) bool { return grant == "live" }
	worker, _, err := s.createWorkspace(t.Context(), principal{admin: true, human: shared.HumanIdentity{ID: "user_alice"}}, workspaceCreate{Project: "default", Key: "multi-sub"})
	if err != nil {
		t.Fatal(err)
	}
	call := func(method, path, user, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+s.cfg.Token)
		r.Header.Set(subscriptionUserHeader, user)
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		return w
	}
	expiry := time.Now().Add(time.Hour)
	claims := base64.RawURLEncoding.EncodeToString([]byte(fmt.Sprintf(`{"exp":%d,"https://api.openai.com/auth":{"chatgpt_account_id":"account"}}`, expiry.Unix())))
	codex := `{"auth_mode":"chatgpt","tokens":{"access_token":"header.` + claims + `.signature","account_id":"account"}}`
	claude := fmt.Sprintf(`{"claudeAiOauth":{"accessToken":"sk-ant-oat-test-secret","refreshToken":"discard-me","expiresAt":%d,"scopes":["user:inference"]}}`, expiry.UnixMilli())
	create := func(user, name, provider, auth string) string {
		t.Helper()
		res := call("POST", "/v1/subscriptions", user, fmt.Sprintf(`{"name":%q,"provider":%q,"auth":%s}`, name, provider, auth))
		checkStatus(t, res, 200)
		var v struct{ ID string }
		decodeResponse(t, res, &v)
		return v.ID
	}
	a := create("user_alice", "Personal", "codex", codex)
	b := create("user_alice", "Work", "codex", strings.Replace(strings.Replace(codex, `"auth_mode"`, `"auto_renew":true,"auth_mode"`, 1), `"access_token"`, `"refresh_token":"stay-private","access_token"`, 1))
	c := create("user_alice", "Claude", "claude", claude)
	d := create("user_alice", "Claude Work", "claude", claude)
	other := create("user_bob", "Other", "codex", codex)
	if res := call("POST", "/v1/subscriptions/"+a, "user_bob", `{"default":true}`); res.Code != 404 {
		t.Fatal("foreign default accepted", res.Code)
	}
	probe := httptest.NewRequest("POST", "/", nil)
	probe = probe.WithContext(context.WithValue(probe.Context(), principalKey{}, principal{human: shared.HumanIdentity{ID: "user_alice"}}))
	if err := s.prepareWorkSubscription(probe, worker.ID, ""); err != nil {
		t.Fatal("fixture work should not require a subscription with the resolver enabled", err)
	}
	s.cfg.DefaultWorkProvider = "claude"
	if err := s.prepareWorkSubscription(probe, worker.ID, ""); err != subscriptionRequired {
		t.Fatal("a native default should require a subscription", err)
	}
	s.cfg.RequireAgentSelection = true
	if err := s.prepareWorkSubscription(probe, worker.ID, ""); err != (shared.CodedError{Status: 409, Code: "AGENT_SELECTION_REQUIRED"}) {
		t.Fatal("subscription-only work should require an agent selection", err)
	}
	if err := s.prepareWorkSubscription(probe, worker.ID, "codex"); err != subscriptionRequired {
		t.Fatal("unconfigured worker should require a login", err)
	}
	if res := call("POST", "/v1/subscriptions/"+a, "user_alice", `{"default":true}`); res.Code != 200 {
		t.Fatal("default selection failed", res.Code)
	}
	if err := s.prepareWorkSubscription(probe, worker.ID, "codex"); err != nil {
		t.Fatal("default was not loaded", err)
	}
	for _, actor := range []principal{{human: shared.HumanIdentity{ID: "user_bob"}}, {projectID: "default"}} {
		foreign := probe.WithContext(context.WithValue(probe.Context(), principalKey{}, actor))
		if err := s.prepareWorkSubscription(foreign, worker.ID, "codex"); err != subscriptionRequired {
			t.Fatal("borrowed another user's binding", err)
		}
	}
	owner, account, err := s.Store.WorkerAgentSubscription(probe.Context(), worker.ID, "codex")
	if err != nil || owner != "user_alice" || account != a {
		t.Fatal("wrong default binding", owner, account, err)
	}
	for _, id := range []string{a, b, c, d} {
		res := call("POST", "/v1/subscriptions/"+id, "user_bob", `{"name":"stolen"}`)
		checkStatus(t, res, 404)
		if res = call("POST", "/v1/subscriptions/"+id+"/delete", "user_bob", "{}"); res.Code != 404 {
			t.Fatal("cross-owner delete", res.Code)
		}
	}
	path := "/v1/workspaces/" + worker.ID + "/subscription/"
	load := func(user, id string) int { return call("POST", path+"load", user, `{"subscription_id":"`+id+`"}`).Code }
	if load("user_alice", a) != 200 || load("user_alice", c) != 200 || load("user_alice", b) != 200 || load("user_alice", d) != 200 {
		t.Fatal("load or switch failed")
	}
	if load("user_bob", a) != 409 || load("user_bob", other) != 409 {
		t.Fatal("another user took over")
	}
	const resolverPath = "/internal/subscriptions/resolve"
	resolver := s.SubscriptionResolverHandler()
	resolve := func(provider, grant string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", resolverPath, strings.NewReader(fmt.Sprintf(`{"workspace_id":%q,"provider":%q,"grant":%q}`, worker.ID, provider, grant)))
		r.Header.Set("Authorization", "Bearer gateway-only")
		w := httptest.NewRecorder()
		resolver.ServeHTTP(w, r)
		return w
	}
	if w := call("POST", resolverPath, "", "{}"); w.Code != 404 {
		t.Fatal("resolver is exposed on the main API", w.Code)
	}
	if got := resolve("codex", "revoked"); got.Code != 401 {
		t.Fatal("resolver accepted a revoked workspace grant")
	}
	if got := resolve("codex", "live"); got.Code != 200 || strings.Contains(got.Body.String(), "stay-private") || strings.Contains(got.Body.String(), "refresh_token") || resolve("claude", "live").Code != 200 {
		t.Fatal("provider resolution failed")
	}
	res := call("GET", "/v1/subscriptions", "user_alice", "")
	if res.Code != 200 || strings.Contains(res.Body.String(), "secret") || strings.Contains(res.Body.String(), "signature") || strings.Contains(res.Body.String(), "discard-me") {
		t.Fatal("credential leaked", res.Code)
	}
	var listed struct {
		Items []struct {
			ID      string
			Workers []string
		}
	}
	decodeResponse(t, res, &listed)
	if len(listed.Items) != 4 {
		t.Fatal("missing subscriptions")
	}
	for _, v := range listed.Items {
		want := v.ID == b || v.ID == d
		if (len(v.Workers) == 1) != want {
			t.Fatal("wrong binding", v.ID)
		}
	}
	if res := call("POST", "/v1/subscriptions/"+b, "user_alice", `{"name":"Renamed"}`); res.Code != 200 {
		t.Fatal("rename", res.Code)
	}
	if res := call("POST", "/v1/subscriptions/"+b, "user_alice", `{"name":"Changed","provider":"claude"}`); res.Code != 400 {
		t.Fatal("provider changed")
	}
	if res := call("POST", "/v1/subscriptions/"+b, "user_alice", `{"name":"Proxy","auth":{"auth_mode":"api_key","api_key":"private-proxy-token","proxy_origin":"https://litellm.test"}}`); res.Code != 200 {
		t.Fatal("replace bound login with API key", res.Code)
	}
	if got := resolve("codex", "live"); got.Code != 200 || !strings.Contains(got.Body.String(), "private-proxy-token") || !strings.Contains(got.Body.String(), "https://litellm.test") {
		t.Fatal("bound worker did not pick up proxy")
	}
	if got := call("GET", "/v1/subscriptions", "user_alice", ""); got.Code != 200 || strings.Contains(got.Body.String(), "private-proxy-token") || !strings.Contains(got.Body.String(), `"mode":"api_key"`) {
		t.Fatal("API key listing")
	}
	if res := call("POST", "/v1/subscriptions/"+a+"/delete", "user_alice", "{}"); res.Code != 200 {
		t.Fatal("delete unused")
	}
	if resolve("codex", "live").Code != 200 {
		t.Fatal("deleting unused account removed active one")
	}
	if res := call("POST", path+"unload", "user_alice", `{"provider":"claude"}`); res.Code != 200 {
		t.Fatal("unload")
	}
	if resolve("claude", "live").Code != 503 || resolve("codex", "live").Code != 200 {
		t.Fatal("unload not provider scoped")
	}
	if res := call("POST", "/v1/subscriptions/"+b+"/delete", "user_alice", "{}"); res.Code != 200 || resolve("codex", "live").Code != 503 {
		t.Fatal("delete did not revoke")
	}
	if load("user_bob", other) != 409 {
		t.Fatal("deleting a login must not transfer the worker")
	}
}

func TestSubscriptionRenewalAcrossControllers(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	other := New(s.Store, rt, s.cfg)
	now := time.Now()
	s.now = func() time.Time { return now }
	other.now = s.now
	const owner = "user_alice"
	c := subscriptions.Credential{AccountID: "account", RefreshToken: "one-time", LoginID: "login_one", ExpiresAt: now.Add(-time.Hour).Unix()}
	sealed, err := s.sealSubscription(owner, "sub_one", c)
	if err != nil {
		t.Fatal(err)
	}
	saved := store.AgentSubscription{ID: "sub_one", Provider: "codex", Name: "Dedicated", Credential: sealed}
	if err := s.Store.SaveAgentSubscription(t.Context(), owner, saved, true); err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	started := make(chan struct{})
	resume := make(chan struct{})
	s.refreshCodex = func(ctx context.Context, c subscriptions.Credential, now time.Time) (subscriptions.Credential, error) {
		if calls.Add(1) == 1 {
			close(started)
		}
		select {
		case <-resume:
		case <-ctx.Done():
			return c, ctx.Err()
		}
		c.RefreshToken = "rotated"
		c.AccessToken = "valid"
		c.RefreshLeaseUntil = 0
		c.ExpiresAt = now.Add(time.Hour).Unix()
		return c, nil
	}
	other.refreshCodex = s.refreshCodex
	results := make(chan error, 2)
	resolve := func(server *Server) {
		got, err := server.validSubscription(t.Context(), owner, saved.ID, "codex")
		if err == nil && got.AccessToken != "valid" {
			err = errors.New("stale token")
		}
		results <- err
	}
	go resolve(s)
	<-started
	go resolve(other)
	saved.Name = "Renamed"
	saved.Credential = ""
	if err := s.Store.SaveAgentSubscription(t.Context(), owner, saved, false); err != nil {
		t.Fatal(err)
	}
	close(resume)
	for range 2 {
		if err := <-results; err != nil {
			t.Fatal(err)
		}
	}
	v, err := s.Store.AgentSubscription(t.Context(), owner, saved.ID)
	if err != nil || v.Name != "Renamed" || calls.Load() != 1 {
		t.Fatal("concurrent refresh or lost rename", err)
	}
	got, err := s.openSubscription(owner, v.ID, v.Credential)
	if err != nil || got.RefreshToken != "rotated" {
		t.Fatal("rotation lost", err)
	}
	now = now.Add(2 * time.Hour)
	s.refreshCodex = func(context.Context, subscriptions.Credential, time.Time) (subscriptions.Credential, error) {
		return subscriptions.Credential{}, subscriptions.ErrRefreshUnavailable
	}
	if _, err := s.validSubscription(t.Context(), owner, v.ID, "codex"); !errors.Is(err, subscriptions.ErrRefreshUnavailable) {
		t.Fatal("transient failure lost", err)
	}
	now = now.Add(time.Minute)
	s.refreshCodex = func(context.Context, subscriptions.Credential, time.Time) (subscriptions.Credential, error) {
		return subscriptions.Credential{}, subscriptions.ErrInvalid
	}
	if _, err := s.validSubscription(t.Context(), owner, v.ID, "codex"); !errors.Is(err, subscriptionRequired) {
		t.Fatal("revocation ignored", err)
	}
	v, err = s.Store.AgentSubscription(t.Context(), owner, v.ID)
	if err != nil {
		t.Fatal(err)
	}
	got, err = s.openSubscription(owner, v.ID, v.Credential)
	if err != nil || got.RefreshToken != "" || !got.Expired(now) {
		t.Fatal("revoked login still renewable", err)
	}
}

func TestLocalOperatorSubscriptionOwner(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	s.cfg.DashboardLocalOperatorToken = "local-operator-token"
	owner := shared.SubscriptionIdentity("local", "operator")
	for _, id := range []string{owner, "user_other"} {
		sealed, err := s.sealSubscription(id, "sub_one", subscriptions.Credential{AccessToken: "test", ExpiresAt: time.Now().Add(time.Hour).Unix()})
		if err != nil {
			t.Fatal(err)
		}
		err = s.Store.SaveAgentSubscription(t.Context(), id, store.AgentSubscription{ID: "sub_one", Name: id, Provider: "codex", Credential: sealed}, true)
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, header := range []string{"", "user_other"} {
		req := httptest.NewRequest("GET", "/v1/subscriptions", nil)
		req.Header.Set("Authorization", "Bearer "+s.cfg.DashboardLocalOperatorToken)
		req.Header.Set(subscriptionUserHeader, header)
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, req)
		if w.Code != 200 || !strings.Contains(w.Body.String(), owner) || strings.Contains(w.Body.String(), "user_other") {
			t.Fatalf("wrong local subscription list: HTTP %d", w.Code)
		}
	}
}

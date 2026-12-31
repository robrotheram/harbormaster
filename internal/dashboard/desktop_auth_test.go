package dashboard

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"agent-workbench/internal/shared"
)

func TestDesktopContract(t *testing.T) {
	data, err := os.ReadFile("testdata/desktop-auth.json")
	if err != nil {
		t.Fatal(err)
	}
	type step struct {
		Path                  string
		Body                  json.RawMessage
		Status, Pending, Gone int
		Response              map[string]any
	}
	var f struct {
		Origin, Authorization string
		Headers               map[string]string `json:"post_headers"`
		Browser               string            `json:"browser_path"`
		Start, Token, Logout  step
		Reads                 []string
		Revoked               int
	}
	if err := json.Unmarshal(data, &f); err != nil {
		t.Fatal(err)
	}
	a, _, _ := authFixture(t)
	cookie := loginAuth(t, a)
	a.origin, a.host = f.Origin, strings.TrimPrefix(f.Origin, "https://")
	a.desktop = newDesktopAuth(a.origin, a.host, "workos:client_test")
	key := strings.Repeat("k", 32)
	wantID := shared.SubscriptionIdentity("workos:client_test", "user_one")
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h, err := shared.VerifyHumanAccess(key, strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "), time.Now())
		if err != nil || h.ID != wantID || h.Email != "operator@example.com" || r.Header.Get("X-Workbench-Subscription-User") != wantID {
			t.Error("missing verified human identity")
		}
		for _, name := range []string{"Cookie", "X-Auth-Request-User", shared.NativeAuthorizationHeader} {
			if r.Header.Get(name) != "" {
				t.Errorf("forwarded %s", name)
			}
		}
		_, _ = w.Write([]byte(r.URL.RequestURI()))
	}))
	defer up.Close()
	a.next, err = NewHostedInteractiveHandler(up.URL, up.URL, strings.Repeat("r", 32), key)
	if err != nil {
		t.Fatal(err)
	}
	call := func(method, path, body, auth string, session *http.Cookie, want int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, f.Origin+path, strings.NewReader(body))
		if method == "POST" {
			for name, value := range f.Headers {
				r.Header.Set(name, value)
			}
		}
		if auth != "" {
			r.Header.Set("Authorization", auth)
		}
		if session != nil {
			r.AddCookie(session)
		}
		r.Header.Set("X-Auth-Request-User", "forged")
		r.Header.Set("X-Workbench-Subscription-User", "forged")
		r.Header.Set(shared.NativeAuthorizationHeader, "forged")
		w := serveRequest(a, r)
		if w.Code != want || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s: got %d, want %d with no-store", method, path, w.Code, want)
		}
		return w
	}
	// Replace only the random strings, then compare the entire wire shape.
	check := func(w *httptest.ResponseRecorder, example map[string]any, keys ...string) map[string]string {
		t.Helper()
		var got map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		values := map[string]string{}
		for _, key := range keys {
			value, ok := got[key].(string)
			if !ok || value == "" || value == example[key] {
				t.Fatalf("invalid %s", key)
			}
			values[key], got[key] = value, example[key]
		}
		if !reflect.DeepEqual(got, example) {
			t.Fatal("response differs from desktop fixture")
		}
		return values
	}
	page := call("GET", f.Browser, "", "", nil, 200)
	if !strings.Contains(page.Body.String(), `href="/auth/login"`) || !strings.Contains(page.Body.String(), "return here") {
		t.Fatal("missing sign-in instructions")
	}
	if w := call("GET", f.Browser, "", "", cookie, 303); w.Header().Get("Location") != "/app/desktop-sign-in" {
		t.Fatal("unexpected approval destination")
	}
	for _, decision := range []string{"deny", "connect"} {
		start := call("POST", f.Start.Path, string(f.Start.Body), "", nil, f.Start.Status)
		codes := check(start, f.Start.Response, "device_code", "user_code")
		poll := strings.ReplaceAll(string(f.Token.Body), f.Start.Response["device_code"].(string), codes["device_code"])
		call("POST", f.Token.Path, poll, "", nil, f.Token.Pending)
		body := fmt.Sprintf(`{"decision":%q,"user_code":%q,"user_id":"user_one","remember":true}`, decision, codes["user_code"])
		call("POST", f.Browser, body, "", nil, 401)
		call("POST", f.Browser, strings.Replace(body, "user_one", "other", 1), "", cookie, 403)
		if decision == "connect" {
			call("POST", f.Browser, strings.Replace(body, "connect", "approve", 1), "", cookie, 403)
		}
		call("POST", f.Browser, body, "", cookie, 204)
		call("POST", f.Browser, body, "", cookie, 410)
		if decision == "deny" {
			call("POST", f.Token.Path, poll, "", nil, f.Token.Gone)
			continue
		}
		result := call("POST", f.Token.Path, poll, "", nil, f.Token.Status)
		values := check(result, f.Token.Response, "access_token", "refresh_token")
		for range 2 {
			renew := fmt.Sprintf(`{"refresh_token":%q}`, values["refresh_token"])
			result = call("POST", f.Token.Path, renew, "", nil, 200)
			call("POST", f.Token.Path, renew, "", nil, 401)
			call("GET", f.Reads[0], "", "Bearer "+values["access_token"], nil, 401)
			values = check(result, f.Token.Response, "access_token", "refresh_token")
		}
		auth := strings.ReplaceAll(f.Authorization, f.Token.Response["access_token"].(string), values["access_token"])
		call("POST", f.Token.Path, poll, "", nil, f.Token.Gone)
		for _, path := range f.Reads {
			w := call("GET", path, "", auth, nil, 200)
			if w.Body.String() != "/v1"+strings.TrimPrefix(path, "/ui-api") {
				t.Errorf("wrong upstream path for %s", path)
			}
		}
		for _, path := range []string{
			"/auth/session",
			"/app/",
			"/dashboard-api/v1/snapshot",
			"/ui-api/workspaces",
			"/ui-api/projects/default/members",
			"/ui-api/projects/default/design-room/live",
			"/ui-api/projects/default/design-room?audit=1",
			"/ui-api/projects?offset=1",
			"/ui-api/board",
			"/ui-api/board?project_id=a&project_id=b",
			"/ui-api/projects/a/files",
			"/ui-api/projects/a/files?view=tree&folder=b",
			"/ui-api/projects/a/files?view=tree&bad=%xx",
			"/ui-api/projects/a/file-versions/v/content/",
			"/ui-api/projects/a%2Ffiles?view=tree",
			"/ui-api/projects/../design-room",
		} {
			call("GET", path, "", auth, cookie, 403)
		}
		for _, prefix := range []string{"ws-one.", "desktop-ws-one.", "preview-" + strings.Repeat("a", 32) + "."} {
			r := httptest.NewRequest("GET", "https://"+prefix+a.host+f.Reads[0], nil)
			r.Header.Set("Authorization", auth)
			if w := serveRequest(a, r); w.Code != 403 {
				t.Errorf("desktop credential on %s: %d", prefix, w.Code)
			}
		}
		call("HEAD", f.Reads[0], "", auth, nil, 403)
		for _, path := range []string{f.Reads[0], "/ui-api/workspaces/ws_one/start", f.Browser, "/auth/logout"} {
			call("POST", path, "{}", auth, cookie, 403)
		}
		call("POST", f.Logout.Path, string(f.Logout.Body), auth, nil, f.Logout.Status)
		call("GET", f.Reads[0], "", auth, cookie, f.Revoked)
		call("POST", f.Token.Path, fmt.Sprintf(`{"refresh_token":%q}`, values["refresh_token"]), "", nil, 401)
	}
}

func TestDesktopRequestGuards(t *testing.T) {
	a, _, _ := authFixture(t)
	cookie := loginAuth(t, a)
	for _, path := range []string{desktopPath, desktopPath + "/start", desktopPath + "/token", desktopPath + "/logout"} {
		for _, key := range []string{"Origin", "X-Workbench-Request", "Content-Type"} {
			r := browserRequest("POST", a.origin+path, a.origin, "{}", cookie)
			r.Header.Del(key)
			if w := serveRequest(a, r); w.Code != 403 {
				t.Errorf("%s without %s: %d", path, key, w.Code)
			}
		}
		r := browserRequest("POST", a.origin+path, "https://foreign.example", "{}", cookie)
		if w := serveRequest(a, r); w.Code != 403 {
			t.Errorf("foreign origin on %s: %d", path, w.Code)
		}
		r = browserRequest("POST", a.origin+path+"?code=invalid", a.origin, "{}", cookie)
		if w := serveRequest(a, r); w.Code != 400 {
			t.Errorf("accepted query on %s", path)
		}
	}
	for _, body := range []string{"null", "{}{}", "{\"email\":\"fake\"}", strings.Repeat(" ", 1024) + "{}"} {
		if w := serveRequest(a, browserRequest("POST", a.origin+desktopPath+"/start", a.origin, body, nil)); w.Code != 400 {
			t.Error("invalid start body accepted")
		}
	}
}

func TestDesktopSingleUseAndBounds(t *testing.T) {
	d := newDesktopAuth("https://example.test", "example.test", "test")
	user := dashboardUser{ID: "user"}
	device, code := d.start()
	var wg sync.WaitGroup
	var approved, issued int
	for range 12 {
		wg.Go(func() {
			if d.decide(code, user, "connect", nil) {
				approved++
			}
			if _, _, status := d.exchange(device); status == 200 {
				issued++
			}
		})
	}
	wg.Wait()
	if approved != 1 || issued != 1 {
		t.Fatal("approval or token replay")
	}
	for token, g := range d.sessions {
		if g.refresh != "" {
			t.Fatal("legacy approval gained renewal access")
		}
		g.expires = time.Now()
		if _, ok := d.lookup(token, false); ok {
			t.Fatal("expired token accepted")
		}
	}
	device, code = d.start()
	d.pending[device].expires = time.Now()
	if d.decide(code, user, "connect", nil) {
		t.Fatal("approved expired code")
	}
	if _, _, status := d.exchange(device); status != 410 {
		t.Fatal("expired poll")
	}
	device, code = d.start()
	for range maxDesktopPolls + 1 {
		d.exchange(device)
	}
	if d.decide(code, user, "connect", nil) {
		t.Fatal("unbounded polling")
	}
	if device, _ := d.start(); device == "" {
		t.Fatal("premature rate limit")
	}
	for range d.starts.Burst() {
		d.start()
	}
	if device, _ := d.start(); device != "" {
		t.Fatal("unlimited starts")
	}
	d = newDesktopAuth("https://example.test", "example.test", "test")
	device, code = d.start()
	d.decide(code, user, "connect", nil)
	for i := range desktopLimit {
		d.sessions[fmt.Sprint(i)] = &desktopGrant{expires: time.Now().Add(time.Minute)}
	}
	if _, _, status := d.exchange(device); status != 429 {
		t.Fatal("unbounded desktop sessions")
	}
	d.revoke(user.ID)
	if _, _, status := d.exchange(device); status != 410 {
		t.Fatal("outstanding approval survived logout")
	}
	for i := range desktopLimit {
		d.pending[fmt.Sprint(i)] = &desktopGrant{expires: time.Now().Add(time.Minute)}
	}
	if device, _ := d.start(); device != "" {
		t.Fatal("unbounded pending requests")
	}
}

func TestRememberedDesktopSession(t *testing.T) {
	d := newDesktopAuth("https://example.test", "example.test", "test")
	user := dashboardUser{ID: "one"}
	device, code := d.start()
	if !d.decide(code, user, "connect", new(true)) {
		t.Fatal("approval")
	}
	old, _, _ := d.exchange(device)
	g := d.sessions[old]
	refresh, end := g.refresh, g.renewUntil
	if _, ok := d.lookup(refresh, false); ok || refresh == "" {
		t.Fatal("renewal used for read or missing")
	}
	g.expires = time.Now().Add(-time.Second)
	if _, ok := d.lookup(old, false); ok {
		t.Fatal("expired bearer accepted")
	}
	next, who, status := d.renew(refresh)
	if status != 200 || next == old || who.ID != user.ID || g.refresh == refresh || g.renewUntil != end {
		t.Fatal("bad rotation")
	}
	if _, _, status := d.renew(refresh); status != 401 {
		t.Fatal("replayed refresh")
	}
	if _, ok := d.lookup(next, true); !ok {
		t.Fatal("logout")
	}
	if _, _, status := d.renew(g.refresh); status != 401 {
		t.Fatal("renewed after logout")
	}
}

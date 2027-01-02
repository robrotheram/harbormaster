package dashboard

import (
	"context"
	"crypto/rand"
	"io"
	"maps"
	"mime"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"agent-workbench/internal/shared"
	"golang.org/x/time/rate"
)

const (
	desktopPath     = "/auth/desktop"
	desktopPrefix   = "hmd_"
	codeTTL         = 5 * time.Minute
	pollInterval    = 3 * time.Second
	approvalTTL     = 30 * 24 * time.Hour
	accessTTL       = 15 * time.Minute
	desktopLimit    = 256
	maxDesktopPolls = int(codeTTL/pollInterval) + 2 // Allow an immediate poll and one retry.
)

type dashboardUser struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Email string `json:"email"`
}

type desktopAccess struct {
	dashboardUser
	management bool
}

type desktopGrant struct {
	code        string
	expires     time.Time
	polls       int
	user        dashboardUser
	management  bool
	refresh     string
	sessionOnly bool
	renewUntil  time.Time
}

// One store per hosted provider. No browser cookies or provider credentials
// are kept here. Approval and token collection each consume a different code.
type desktopAuth struct {
	origin, host, issuer string
	starts, decisions    *rate.Limiter
	mu                   sync.Mutex
	pending              map[string]*desktopGrant
	sessions             map[string]*desktopGrant
}

func newDesktopAuth(origin, host, issuer string) *desktopAuth {
	return &desktopAuth{
		origin: origin, host: host, issuer: issuer,
		starts: rate.NewLimiter(1, 16), decisions: rate.NewLimiter(1, 12),
		pending: make(map[string]*desktopGrant), sessions: make(map[string]*desktopGrant),
	}
}

func (d *desktopAuth) start() (device, code string) {
	if !d.starts.Allow() {
		return "", ""
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	now := time.Now()
	maps.DeleteFunc(d.pending, func(_ string, g *desktopGrant) bool { return !now.Before(g.expires) })
	if len(d.pending) >= desktopLimit {
		return "", ""
	}
	code = rand.Text()[:8] // 40 bits, with a separate rate limit on approval attempts.
	for _, g := range d.pending {
		if g.code == code {
			return "", ""
		}
	}
	device = rand.Text()
	d.pending[device] = &desktopGrant{code: code, expires: now.Add(codeTTL)}
	return device, code[:4] + "-" + code[4:]
}

func (d *desktopAuth) decide(code string, user dashboardUser, decision string, remember *bool) bool {
	code = strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(code), "-", ""))
	d.mu.Lock()
	defer d.mu.Unlock()
	for device, g := range d.pending {
		if code != "" && g.code == code && time.Now().Before(g.expires) {
			if decision == "connect" || decision == "manage" {
				g.code, g.user, g.management = "", user, decision == "manage"
				// Older approval pages omitted remember and promised a
				// single 15-minute session. Honor that choice.
				if remember != nil {
					g.sessionOnly = !*remember
					g.renewUntil = time.Now().Add(approvalTTL)
				}
			} else {
				delete(d.pending, device)
			}
			return true
		}
	}
	return false
}

func (d *desktopAuth) exchange(device string) (string, dashboardUser, int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	now := time.Now()
	g := d.pending[device]
	if g == nil || !now.Before(g.expires) || g.polls >= maxDesktopPolls {
		delete(d.pending, device)
		return "", dashboardUser{}, http.StatusGone
	}
	g.polls++
	if g.user.ID == "" {
		return "", dashboardUser{}, http.StatusAccepted
	}
	maps.DeleteFunc(d.sessions, func(_ string, s *desktopGrant) bool { return !now.Before(s.expires) && !now.Before(s.renewUntil) })
	if len(d.sessions) >= desktopLimit {
		return "", dashboardUser{}, http.StatusTooManyRequests
	}
	delete(d.pending, device)
	return d.issueAccess(g, now), g.user, http.StatusOK
}

// The refresh credential can only be exchanged here. A renewal rotates both
// credentials without extending the lifetime approved in the browser.
func (d *desktopAuth) issueAccess(g *desktopGrant, now time.Time) string {
	token := desktopPrefix + rand.Text()
	g.expires = now.Add(accessTTL)
	if !g.renewUntil.IsZero() {
		g.refresh = "hmr_" + rand.Text()
		if g.renewUntil.Before(g.expires) {
			g.expires = g.renewUntil
		}
	}
	d.sessions[token] = g
	return token
}

func (d *desktopAuth) renew(refresh string) (string, dashboardUser, int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	now := time.Now()
	for token, g := range d.sessions {
		if refresh != "" && g.refresh == refresh && now.Before(g.renewUntil) {
			delete(d.sessions, token)
			return d.issueAccess(g, now), g.user, 200
		}
	}
	return "", dashboardUser{}, 401
}

func (d *desktopAuth) revoke(id string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	matches := func(_ string, g *desktopGrant) bool { return g.user.ID == id }
	maps.DeleteFunc(d.pending, matches)
	maps.DeleteFunc(d.sessions, matches)
}

func (d *desktopAuth) lookup(token string, logout bool) (desktopAccess, bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	g := d.sessions[token]
	if g == nil {
		return desktopAccess{}, false
	}
	if !time.Now().Before(g.expires) {
		if !time.Now().Before(g.renewUntil) || logout {
			delete(d.sessions, token)
		}
		return desktopAccess{}, false
	}
	if logout {
		delete(d.sessions, token)
	}
	return desktopAccess{g.user, g.management}, true
}

func desktopRead(r *http.Request) bool {
	if r.Method != http.MethodGet || r.URL.EscapedPath() != r.URL.Path || r.URL.ForceQuery || r.ContentLength != 0 {
		return false
	}
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return false
	}
	for _, values := range q {
		if len(values) != 1 {
			return false
		}
	}
	after := q.Get("after")
	if q.Has("after") && after == "" {
		return false
	}
	q.Del("after")
	switch r.URL.Path {
	case "/ui-api/projects":
		return r.URL.RawQuery == ""
	case "/ui-api/board":
		return len(q) == 1 && shared.ValidID(q.Get("project_id")) &&
			(after == "" || shared.ValidID(after) && strings.HasPrefix(after, "work_"))
	}
	path, ok := strings.CutPrefix(r.URL.Path, "/ui-api/projects/")
	project, resource, _ := strings.Cut(path, "/")
	if !ok || !shared.ValidID(project) {
		return false
	}
	if resource == "files" {
		return len(q) == 1 && q.Get("view") == "tree" && (after == "" || shared.ValidProjectFile(after))
	}
	version, ok := strings.CutPrefix(resource, "file-versions/")
	id, content, _ := strings.Cut(version, "/")
	return r.URL.RawQuery == "" && (resource == "design-room" || ok && shared.ValidID(id) && content == "content")
}

// Intercept desktop credentials before browser or worker authentication. A
// browser cookie must never widen the scope of a desktop request.
func (d *desktopAuth) serve(next http.Handler, w http.ResponseWriter, r *http.Request) bool {
	auth := r.Header.Values("Authorization")
	path := r.URL.Path
	endpoint := path == desktopPath || strings.HasPrefix(path, desktopPath+"/")
	if !endpoint && !slices.ContainsFunc(auth, func(value string) bool {
		_, token, _ := strings.Cut(value, " ")
		return strings.HasPrefix(strings.TrimSpace(token), desktopPrefix)
	}) {
		return false
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if !strings.EqualFold(r.Host, d.host) || len(r.Header.Values("Origin")) > 1 || (r.Header.Get("Origin") != "" && r.Header.Get("Origin") != d.origin) {
		writeError(w, 403, "ORIGIN_REJECTED")
		return true
	}
	if !endpoint {
		d.bearer(next, w, r, false)
		return true
	}
	if r.URL.RawQuery != "" || r.URL.ForceQuery || r.URL.EscapedPath() != path {
		writeError(w, 400, "INVALID_REQUEST")
		return true
	}
	if path != desktopPath+"/logout" && len(auth) != 0 {
		writeError(w, 403, "DESKTOP_SCOPE")
		return true
	}
	if path == desktopPath && r.Method == http.MethodGet {
		return false // Resolve the browser session with the configured provider.
	}
	if r.Method != http.MethodPost {
		writeError(w, 405, "METHOD_NOT_ALLOWED")
		return true
	}
	// Browser approval has the same CSRF boundary as dashboard mutations.
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if r.Header.Get("Origin") != d.origin || len(r.Header.Values("X-Workbench-Request")) != 1 || r.Header.Get("X-Workbench-Request") != "1" ||
		len(r.Header.Values("Content-Type")) != 1 || err != nil || media != "application/json" {
		writeError(w, 403, "ORIGIN_REJECTED")
		return true
	}
	switch path {
	case desktopPath:
		return false // Approval requires a verified browser session too.
	case desktopPath + "/start", desktopPath + "/logout":
		var empty *struct{}
		if !shared.Decode(w, r, &empty, 1024) {
			return true
		}
		if empty == nil {
			writeError(w, 400, "INVALID_REQUEST")
		} else if path == desktopPath+"/start" {
			d.issue(w)
		} else {
			d.bearer(next, w, r, true)
		}
	case desktopPath + "/token":
		d.poll(w, r)
	default:
		writeError(w, 404, "NOT_FOUND")
	}
	return true
}

func (d *desktopAuth) bearer(next http.Handler, w http.ResponseWriter, r *http.Request, logout bool) {
	scheme, token, _ := strings.Cut(r.Header.Get("Authorization"), " ")
	if len(r.Header.Values("Authorization")) != 1 || !strings.EqualFold(scheme, "Bearer") {
		writeError(w, 401, "AUTH_REQUIRED")
		return
	}
	user, ok := d.lookup(token, logout)
	if !ok {
		writeError(w, 401, "AUTH_REQUIRED")
	} else if logout {
		w.WriteHeader(http.StatusNoContent)
	} else if !desktopRead(r) && !desktopConversation(r, d.origin, user.management) && !(user.management && desktopManagement(r, d.origin)) {
		writeError(w, 403, "DESKTOP_SCOPE")
	} else {
		r = r.WithContext(context.WithValue(r.Context(), authenticatedOriginKey{}, d.origin))
		// Only the adapter’s newly signed human claim goes upstream.
		accept, tag := r.Header.Get("Accept"), r.Header.Get("If-None-Match")
		contentType := r.Header.Get("Content-Type")
		r.Header = make(http.Header)
		if r.Method == http.MethodPost {
			r.Header.Set("Content-Type", contentType) // Exact JSON or validated binary upload.
			r.Header.Set("X-Workbench-Request", "1")
			r = r.WithContext(context.WithValue(r.Context(), desktopMutationKey{}, true))
		} else if accept == readerType {
			r.Header.Set("Accept", readerType)
			r.Header.Set("If-None-Match", tag)
		}
		next.ServeHTTP(w, withHumanIdentity(r, d.issuer, user.ID, user.Email))
	}
}

func (d *desktopAuth) issue(w http.ResponseWriter) {
	device, code := d.start()
	if device == "" {
		writeError(w, 429, "RATE_LIMITED")
		return
	}
	shared.JSON(w, 200, map[string]any{"device_code": device, "user_code": code, "expires_in": int(codeTTL / time.Second), "interval": int(pollInterval / time.Second)})
}

func (d *desktopAuth) poll(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Device  string `json:"device_code"`
		Refresh string `json:"refresh_token"`
	}
	if !shared.Decode(w, r, &input, 1024) {
		return
	}
	if (input.Device == "") == (input.Refresh == "") {
		writeError(w, 400, "INVALID_REQUEST")
		return
	}
	var token string
	var user dashboardUser
	var status int
	if input.Device != "" {
		token, user, status = d.exchange(input.Device)
	} else {
		token, user, status = d.renew(input.Refresh)
	}
	if status != 200 {
		w.WriteHeader(status)
		return
	}
	d.mu.Lock()
	session := d.sessions[token]
	if session == nil {
		d.mu.Unlock()
		w.WriteHeader(401)
		return
	}
	seconds := int((time.Until(session.expires) + time.Second - 1) / time.Second)
	response := map[string]any{"access_token": token, "expires_in": seconds, "user": user, "conversations": true, "management": session.management, "review_outputs": session.management}
	// Older clients persist every refresh_token they receive.
	if session.sessionOnly {
		response["session_refresh_token"] = session.refresh
	} else if session.refresh != "" {
		response["refresh_token"] = session.refresh
	}
	d.mu.Unlock()
	shared.JSON(w, 200, response)
}

func desktopSignIn(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, 401, "AUTH_REQUIRED")
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
	_, _ = io.WriteString(w, `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Harbor sign-in · Harbormaster</title><style>`+connectionCSS+`</style>
<main><h1>Sign in to connect Harbor</h1>
<p>Sign in to Harbormaster in a new tab. Then return here and <a href="/auth/desktop">reload this page</a> to enter the code from Harbor.</p>
<a class="action" href="/auth/login" target="_blank" rel="noopener noreferrer">Sign in</a></main></html>`)
}

func (d *desktopAuth) browser(w http.ResponseWriter, r *http.Request, user dashboardUser) {
	if r.Method == http.MethodGet {
		http.Redirect(w, r, "/app/desktop-sign-in", http.StatusSeeOther)
		return
	}
	var input struct {
		Code     string `json:"user_code"`
		Decision string `json:"decision"`
		Remember *bool  `json:"remember"`
		UserID   string `json:"user_id"`
	}
	if !d.decisions.Allow() {
		writeError(w, 429, "RATE_LIMITED")
		return
	}
	if !shared.Decode(w, r, &input, 1024) {
		return
	}
	// A stale browser tab offering read-only access sends "approve".
	// Only the updated page discloses that Harbor can run project agents.
	if input.UserID != user.ID || (input.Decision != "connect" && input.Decision != "manage" && input.Decision != "deny") {
		writeError(w, 403, "INVALID_REQUEST")
		return
	}
	if !d.decide(input.Code, user, input.Decision, input.Remember) {
		writeError(w, 410, "INVALID_CODE")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

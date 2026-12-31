package dashboard

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"agent-workbench/internal/shared"
)

// The local single-operator launcher is a separate surface from the read-only
// operational snapshot using a control-plane credential.
func NewInteractiveHandler(readURL, controlURL, token string) (http.Handler, error) {
	return newInteractiveHandler(readURL, controlURL, shared.DashboardReadToken(token), token, token)
}

func NewLocalInteractiveHandler(readURL, controlURL, readToken, operatorToken string) (http.Handler, error) {
	if len(readToken) < 32 || len(operatorToken) < 32 || readToken == operatorToken {
		return nil, errors.New("local dashboard requires distinct snapshot and operator credentials")
	}
	return newInteractiveHandler(readURL, controlURL, readToken, operatorToken, operatorToken)
}

func NewHostedInteractiveHandler(readURL, controlURL, readToken, signingKey string) (http.Handler, error) {
	if len(readToken) < 32 || len(signingKey) < 32 || readToken == signingKey {
		return nil, errors.New("hosted dashboard requires distinct snapshot and signing credentials")
	}
	return newInteractiveHandler(readURL, controlURL, readToken, signingKey, "")
}

func newInteractiveHandler(readURL, controlURL, readToken, token, localOperator string) (http.Handler, error) {
	read, err := NewHandler(readURL, readToken)
	if err != nil {
		return nil, err
	}
	u, err := url.Parse(controlURL)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.Path != "" || u.RawQuery != "" || token == "" {
		return nil, errors.New("invalid launcher upstream")
	}
	type ticket struct {
		human   *shared.HumanIdentity
		id      string
		expires time.Time
		session context.Context
		cancel  context.CancelFunc
	}
	binding := func(t ticket) (*shared.HumanIdentity, time.Time) { return t.human, t.expires }
	var ticketsMu sync.Mutex
	tickets := map[string]ticket{}
	consoleSessions := map[string]ticket{}
	client := &http.Client{Timeout: 35 * time.Second, Transport: &http.Transport{Proxy: nil}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	previews := newPreviewIngress(client, controlURL, token)
	previews.localOperator = localOperator
	closeTicket := func(t ticket) {
		if t.cancel != nil {
			t.cancel()
		}
	}
	revoke := func(user string) {
		ticketsMu.Lock()
		for _, entries := range []map[string]ticket{tickets, consoleSessions} {
			for key, entry := range entries {
				if entry.human != nil && entry.human.ID == user {
					closeTicket(entry)
					delete(entries, key)
				}
			}
		}
		ticketsMu.Unlock()
		previews.revoke(user)
	}
	sign := func(id, expires string) string {
		mac := hmac.New(sha256.New, []byte(token))
		mac.Write([]byte("console:" + id + ":" + expires))
		return expires + "." + hex.EncodeToString(mac.Sum(nil))
	}
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := strings.ToLower(r.Host)
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		if label, ok := r.Context().Value(publicWorkerIngressKey{}).(string); ok {
			host = label + ".localhost"
		}
		desktop := strings.HasPrefix(host, "desktop-ws-") && strings.HasSuffix(host, ".localhost")
		if origin := r.Header.Get("Origin"); origin != "" {
			parsed, e := url.Parse(origin)
			nativeOrigin := desktop && (origin == "t3code://app" || origin == "t3code-dev://app")
			if !nativeOrigin && (e != nil || (parsed.Scheme != "http" && r.Context().Value(authenticatedOriginKey{}) != origin) || !strings.EqualFold(parsed.Host, r.Host)) {
				writeError(w, 403, "ORIGIN_REJECTED")
				return
			}
		}
		if desktop {
			if localOperator == "" {
				writeError(w, 403, "OPERATOR_ACCESS_REQUIRED")
				return
			}
			id := strings.Replace(strings.TrimSuffix(strings.TrimPrefix(host, "desktop-"), ".localhost"), "ws-", "ws_", 1)
			if !shared.ValidID(id) || !strings.HasPrefix(id, "ws_") {
				writeError(w, 404, "NOT_FOUND")
				return
			}
			r.Header.Set(shared.NativeAuthorizationHeader, r.Header.Get("Authorization"))
			r.Header.Del("Cookie")
			w.Header().Set("Cache-Control", "no-store")
			shared.Proxy(w, r, controlURL, "/v1/workspaces/"+id+"/desktop"+r.URL.Path, token)
			return
		}
		if strings.HasPrefix(host, "preview-") && strings.HasSuffix(host, ".localhost") {
			previews.serve(w, r)
			return
		}
		if strings.HasSuffix(host, ".localhost") {
			label := strings.TrimSuffix(host, ".localhost")
			id := strings.Replace(label, "ws-", "ws_", 1)
			if !strings.HasPrefix(label, "ws-") || !shared.ValidID(id) || !strings.HasPrefix(id, "ws_") {
				writeError(w, 404, "NOT_FOUND")
				return
			}
			w.Header().Set("Referrer-Policy", "no-referrer")
			w.Header().Set("X-Frame-Options", "DENY")
			w.Header().Set("Cache-Control", "no-store")
			if serveConnectionAsset(w, r) {
				return
			}
			if r.URL.Path == "/connect" && r.Method == "GET" {
				serveConnectionPage(w, r, "worker", "", http.StatusOK)
				return
			}
			if r.URL.Path == "/connect" && r.Method == "POST" {
				if r.Header.Get("X-Workbench-Request") != "1" {
					writeError(w, 403, "ORIGIN_REJECTED")
					return
				}
				var input struct {
					Ticket string `json:"ticket"`
				}
				if !shared.Decode(w, r, &input, 1024) {
					return
				}
				ticketsMu.Lock()
				issued, ok := tickets[input.Ticket]
				delete(tickets, input.Ticket)
				if !ok || issued.id != id || time.Now().After(issued.expires) {
					ticketsMu.Unlock()
					writeError(w, 403, "CONNECTION_EXPIRED")
					return
				}
				expiry := time.Now().Add(12 * time.Hour)
				cookieValue := sign(id, strconv.FormatInt(expiry.Unix(), 10))
				if issued.human != nil {
					cookieValue = shared.NewID("session_")
					limitConnections(consoleSessions, issued.human, 16, binding, closeTicket)
					if len(consoleSessions) >= 256 {
						ticketsMu.Unlock()
						writeError(w, 429, "TOO_MANY_CONNECTIONS")
						return
					}
					session, cancel := context.WithDeadline(context.Background(), expiry)
					consoleSessions[cookieValue] = ticket{human: issued.human, id: id, expires: expiry, session: session, cancel: cancel}
				}
				ticketsMu.Unlock()
				http.SetCookie(w, &http.Cookie{Name: hostCookieName("awb_console", workerSecure(r)), Value: cookieValue, Path: "/", HttpOnly: true, Secure: workerSecure(r), SameSite: http.SameSiteStrictMode, Expires: expiry})
				shared.JSON(w, 200, map[string]bool{"connected": true})
				return
			}
			cookie, e := uniqueCookie(r, hostCookieName("awb_console", workerSecure(r)))
			valid := false
			if e == nil {
				ticketsMu.Lock()
				session, ok := consoleSessions[cookie.Value]
				ticketsMu.Unlock()
				if ok && session.id == id && time.Now().Before(session.expires) && session.human != nil {
					valid = true
					r = r.WithContext(context.WithValue(r.Context(), humanIdentityKey{}, *session.human))
					if session.session != nil {
						var done func()
						r, done = withWorkerSession(r, session.session)
						defer done()
					}
				}
				parts := strings.Split(cookie.Value, ".")
				if len(parts) == 2 {
					expires, e := strconv.ParseInt(parts[0], 10, 64)
					valid = e == nil && expires > time.Now().Unix() && hmac.Equal([]byte(cookie.Value), []byte(sign(id, parts[0])))
				}
			}
			requestToken := humanToken(r, token, localOperator)
			if !valid || requestToken == "" {
				writeConnectionError(w, r, 401, "OPEN_FROM_WORKSPACE_LAUNCHER", "worker")
				return
			}
			r.Header.Del("Cookie")
			shared.Proxy(w, r, controlURL, "/v1/workspaces/"+id+"/console"+r.URL.Path, requestToken)
			return
		}
		if host != "127.0.0.1" && host != "localhost" && r.Context().Value(authenticatedOriginKey{}) == nil {
			writeError(w, 403, "HOST_REJECTED")
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		if serveFrontend(w, r) {
			return
		}

		if strings.HasPrefix(r.URL.Path, "/ui-api/") {
			requestToken := humanToken(r, token, localOperator)
			if requestToken == "" {
				writeError(w, 401, "UNAUTHORIZED")
				return
			}
			r.Header.Del("X-Workbench-Subscription-User")
			if identity, ok := r.Context().Value(subscriptionIdentityKey{}).(string); ok {
				r.Header.Set("X-Workbench-Subscription-User", identity)
			}
			if r.Header.Get("Accept") == readerType && (desktopRead(r) || inventoryRead(r)) {
				serveReader(w, r, client, controlURL, requestToken)
				return
			}
			path := strings.TrimPrefix(r.URL.Path, "/ui-api")
			parts := strings.Split(strings.Trim(path, "/"), "/")
			query := r.URL.Query()
			upload := r.Method == http.MethodPost && len(parts) == 5 && (parts[0] == "workspaces" || parts[0] == "projects") && parts[2] == "analysis" && parts[3] == "datasets" && parts[4] == "upload"
			validQuery := true
			for key, values := range query {
				if key == "edit" && len(values) == 1 && shared.ValidID(values[0]) && r.Method == http.MethodGet && len(parts) == 4 && parts[0] == "projects" && parts[2] == "analysis" && parts[3] == "sources" {
					continue
				}
				if key == "candidate" && len(values) == 1 && r.Method == http.MethodGet && len(parts) == 5 &&
					parts[0] == "projects" && parts[2] == "features" && parts[4] == "build" {
					if n, err := strconv.Atoi(values[0]); err == nil && n > 0 && strconv.Itoa(n) == values[0] {
						continue
					}
				}
				if key == "audit" && len(values) == 1 && values[0] == "1" && r.Method == http.MethodGet && len(parts) >= 3 && parts[0] == "projects" && parts[2] == "design-room" && (len(parts) == 3 || (len(parts) == 4 && (parts[3] == "discussion" || parts[3] == "threads"))) {
					continue
				}
				if key == "thread" && len(values) == 1 && shared.ValidID(values[0]) && r.Method == http.MethodGet && len(parts) >= 3 && parts[0] == "projects" && parts[2] == "design-room" && (len(parts) == 3 || (len(parts) == 4 && parts[3] == "discussion")) {
					continue
				}
				if key == "presence" && len(values) == 1 && values[0] == "1" && r.Method == http.MethodGet && len(parts) == 4 && parts[0] == "projects" && parts[2] == "design-room" && parts[3] == "live" {
					continue
				}
				if key == "revision" && len(values) == 1 && values[0] == "first" && r.Method == http.MethodGet && len(parts) == 3 && parts[0] == "work-items" && parts[2] == "instruction" {
					continue
				}
				if key == "view" && len(values) == 1 && values[0] == "tree" && r.Method == http.MethodGet && len(parts) == 3 && parts[0] == "projects" && parts[2] == "files" {
					continue
				}
				if key == "view" && len(values) == 1 && values[0] == "graph" && r.Method == http.MethodPost &&
					len(parts) == 5 && parts[0] == "projects" && parts[2] == "checkouts" && parts[4] == "repository" {
					continue
				}
				if r.Method == http.MethodGet && len(parts) == 5 && parts[0] == "projects" &&
					parts[2] == "repositories" && (parts[4] == "tree" || parts[4] == "file") &&
					len(values) == 1 && (key == "folder" || key == "branch" || key == "commit" || key == "page" || key == "name") {
					continue
				}
				if key == "folder" && r.Method == http.MethodGet && len(parts) == 3 && parts[0] == "projects" && parts[2] == "files" && len(values) == 1 {
					continue
				}
				if upload && key == "name" && len(values) == 1 && shared.AnalysisFilename(values[0]) {
					continue
				}
				if key == "page" && len(values) == 1 && r.Method == "GET" && len(parts) == 3 && parts[0] == "forge-connections" && parts[2] == "issues" {
					continue
				}
				if key == "templates" && len(values) == 1 && values[0] == "1" && r.Method == "GET" && len(parts) == 1 && parts[0] == "workspaces" {
					continue
				}
				if key == "episode" && len(values) == 1 && shared.ValidID(values[0]) && r.Method == "GET" && len(parts) == 3 && parts[0] == "workspaces" && parts[2] == "history" {
					continue
				}
				if key == "no_start" && len(values) == 1 && values[0] == "1" && r.Method == "GET" && len(parts) == 5 && parts[0] == "workspaces" && parts[2] == "tasks" && parts[4] == "result" {
					continue
				}
				if (key == "workspace_id" || key == "kind") && len(values) == 1 && r.Method == "GET" && len(parts) == 3 && parts[0] == "projects" && parts[2] == "audit-history" {
					continue
				}
				if key != "project_id" && key != "offset" && key != "limit" && key != "after" && key != "before" && key != "until" && key != "order" || len(values) != 1 {
					validQuery = false
				}
			}
			if !validQuery {
				writeError(w, 400, "INVALID_REQUEST")
				return
			}
			if len(parts) == 5 && parts[0] == "workspaces" && parts[2] == "services" && parts[4] == "connect" && r.Method == "POST" {
				if r.Header.Get("X-Workbench-Request") != "1" {
					writeError(w, 403, "ORIGIN_REJECTED")
					return
				}
				previews.issue(w, r, parts[1], parts[3])
				return
			}
			limit := shared.DashboardBodyLimit(r.Method, path)
			if limit == 0 {
				writeError(w, 404, "NOT_FOUND")
				return
			}
			validContent := strings.HasPrefix(r.Header.Get("Content-Type"), "application/json")
			if upload {
				validContent = r.Header.Get("Content-Type") == "application/octet-stream"
				if !shared.AnalysisFilename(query.Get("name")) || r.ContentLength > shared.AnalysisUploadLimit {
					writeError(w, 400, "INVALID_DATASET_UPLOAD")
					return
				}
			}
			if r.Method == "POST" && (r.Header.Get("X-Workbench-Request") != "1" || !validContent) {
				writeError(w, 403, "ORIGIN_REJECTED")
				return
			}
			r.Body = http.MaxBytesReader(w, r.Body, limit)
			if len(parts) == 3 && parts[2] == "desktop-pair" && r.Context().Value(humanIdentityKey{}) != nil {
				writeError(w, 403, "OPERATOR_ACCESS_REQUIRED")
				return
			}
			if len(parts) == 3 && parts[0] == "workspaces" && (parts[2] == "start" || parts[2] == "update" || parts[2] == "desktop-pair") {
				payload, e := io.ReadAll(r.Body)
				if e != nil {
					writeError(w, 400, "INVALID_REQUEST")
					return
				}
				action := "start"
				lifecycleClient := *client
				if parts[2] == "update" {
					action = "update"
					// A running worker must finish a guarded stop before the start deadline begins.
					lifecycleClient.Timeout = 90 * time.Second
				}
				request, e := http.NewRequestWithContext(r.Context(), "POST", controlURL+"/v1/workspaces/"+parts[1]+"/"+action, bytes.NewReader(payload))
				if e != nil {
					writeError(w, 503, "CONSOLE_UNAVAILABLE")
					return
				}
				request.Header.Set("Authorization", "Bearer "+requestToken)
				request.Header.Set("Content-Type", "application/json")
				response, e := lifecycleClient.Do(request)
				if e != nil {
					writeError(w, 503, "CONSOLE_UNAVAILABLE")
					return
				}
				defer response.Body.Close()
				data, e := io.ReadAll(io.LimitReader(response.Body, (1<<20)+1))
				if e != nil || len(data) > 1<<20 {
					writeError(w, 503, "CONSOLE_UNAVAILABLE")
					return
				}
				var result map[string]any
				if json.Unmarshal(data, &result) != nil {
					writeError(w, 503, "CONSOLE_UNAVAILABLE")
					return
				}
				// Harbor can wake an agent for model discovery, but never receives a console ticket.
				if response.StatusCode == 200 && action == "start" && r.Context().Value(desktopMutationKey{}) == nil {
					if parts[2] == "desktop-pair" {
						issueDesktopPair(w, r, client, controlURL, token, parts[1])
						return
					}
					key := shared.NewID("connect_")
					ticketsMu.Lock()
					var human *shared.HumanIdentity
					if h, ok := r.Context().Value(humanIdentityKey{}).(shared.HumanIdentity); ok {
						human = &h
					}
					limitConnections(tickets, human, 8, binding, nil)
					if len(tickets) >= 256 {
						ticketsMu.Unlock()
						writeError(w, 429, "TOO_MANY_CONNECTIONS")
						return
					}
					tickets[key] = ticket{human: human, id: parts[1], expires: time.Now().Add(time.Minute)}
					ticketsMu.Unlock()
					result["console_ticket"] = key
				}
				shared.JSON(w, response.StatusCode, result)
				return
			}
			shared.Proxy(w, r, controlURL, "/v1"+path, requestToken)
			return
		}

		read.ServeHTTP(w, r)
	})
	return interactiveSessions{Handler: handler, revoke: revoke}, nil
}

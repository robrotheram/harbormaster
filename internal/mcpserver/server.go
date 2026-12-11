package mcpserver

import (
	"agent-workbench/internal/shared"
	"context"
	"errors"
	"net"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/jsonrpc"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type Config struct {
	HermesEnabled   bool
	ControlplaneURL string
	ExchangeToken   string
	AllowedHosts    []string
}

// ConfigFromEnv only accepts file-provisioned credentials. It never falls back
// to inline environment tokens or caller-supplied control-plane identities.
func ConfigFromEnv() (Config, error) {
	c := Config{ControlplaneURL: os.Getenv("CONTROLPLANE_URL"), HermesEnabled: os.Getenv("HERMES_MCP_ENABLED") == "true"}
	if c.ControlplaneURL == "" {
		c.ControlplaneURL = "http://controlplane:8080"
	}
	read := func(name string) (string, error) {
		p := os.Getenv(name)
		if p == "" {
			return "", errors.New("missing credential file configuration")
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return "", errors.New("cannot read credential file")
		}
		s := strings.TrimSpace(string(b))
		if !validToken(s) {
			return "", errors.New("invalid credential file")
		}
		return s, nil
	}
	var err error
	if c.ExchangeToken, err = read("MCP_EXCHANGE_TOKEN_FILE"); err != nil {
		return c, err
	}
	hosts := os.Getenv("MCP_ALLOWED_HOSTS")
	if hosts == "" {
		hosts = "localhost,127.0.0.1,mcp"
	}
	c.AllowedHosts = strings.Split(hosts, ",")
	return c, nil
}

func validToken(s string) bool {
	return len(s) >= 32 && len(s) <= 8192 && !strings.ContainsAny(s, " \t\r\n")
}

func New(c Config) (http.Handler, error) {
	return newServer(c, 100*time.Millisecond)
}

func newServer(c Config, retryDelay time.Duration) (http.Handler, error) {
	u, err := url.Parse(c.ControlplaneURL)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return nil, errors.New("invalid control-plane URL")
	}
	if !validToken(c.ExchangeToken) {
		return nil, errors.New("valid MCP exchange credential required")
	}
	if len(c.AllowedHosts) == 0 {
		c.AllowedHosts = []string{"localhost", "127.0.0.1", "mcp"}
	}
	for i, h := range c.AllowedHosts {
		h = strings.ToLower(strings.TrimSpace(h))
		if !validAuthority(h) {
			return nil, errors.New("invalid allowed host")
		}
		c.AllowedHosts[i] = h
	}
	cp := &controlClient{retryDelay: retryDelay, base: strings.TrimRight(c.ControlplaneURL, "/"), client: &http.Client{Timeout: 35 * time.Second, Transport: &http.Transport{Proxy: nil}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	exchange := *cp
	exchange.token = c.ExchangeToken
	server := mcp.NewServer(&mcp.Implementation{Name: "agent-workbench", Version: "0.1.0"}, nil)
	registerTools(server, cp)
	projectServer := mcp.NewServer(&mcp.Implementation{Name: "workbench-project", Version: "1"}, nil)
	registerCoordinationTools(projectServer, cp)
	registerWorkTools(projectServer, cp)
	registerFactoryTools(projectServer, cp)
	projectServer.RemoveTools("work_review")
	projectServer.AddReceivingMiddleware(func(next mcp.MethodHandler) mcp.MethodHandler {
		return func(ctx context.Context, method string, request mcp.Request) (mcp.Result, error) {
			if method == "tools/call" {
				call, ok := request.(*mcp.CallToolRequest)
				if !ok || call.Params == nil || !shared.ProjectToolAllowed(call.Params.Name) {
					return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidParams, Message: "tool not permitted for project access"}
				}
			}
			return next(ctx, method, request)
		}
	})
	stream := mcp.NewStreamableHTTPHandler(func(r *http.Request) *mcp.Server {
		if r.URL.Path == "/project-mcp" {
			return projectServer
		}
		return server
	}, &mcp.StreamableHTTPOptions{
		Stateless: true, JSONResponse: true, MaxRequestBodyBytes: 512 << 10,
		PropagateRequestCancellation: true,
		// The outer middleware enforces the explicit Host allowlist on every
		// interface, including loopback and container-network requests.
		DisableLocalhostProtection: true,
	})
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	authenticated := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if !allowedAuthority(r.Host, c.AllowedHosts) || !allowedOrigin(r, c.AllowedHosts) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		a := r.Header.Values("Authorization")
		if len(a) != 1 {
			http.Error(w, "unauthorized", 401)
			return
		}
		credential := strings.TrimPrefix(a[0], "Bearer ")
		if credential == a[0] || !validToken(credential) {
			http.Error(w, "unauthorized", 401)
			return
		}
		kind := "client"
		if r.URL.Path == "/hermes-mcp" {
			kind = "hermes"
		}
		var access struct {
			Project string `json:"project_id"`
			Token   string `json:"access_token"`
		}
		err := exchange.do(r.Context(), "POST", "/v1/mcp/exchange", map[string]string{"kind": kind, "credential": credential}, &access)
		if err != nil {
			var code shared.CodedError
			if errors.As(err, &code) && code.Code == "UNAUTHORIZED" {
				http.Error(w, "unauthorized", 401)
			} else {
				http.Error(w, "credential verifier unavailable", 503)
			}
			return
		}
		if !shared.ValidID(access.Project) || !validToken(access.Token) {
			http.Error(w, "invalid verifier response", 503)
			return
		}
		if kind == "hermes" {
			r.URL.Path = "/project-mcp"
		}
		r = r.WithContext(context.WithValue(r.Context(), accessContextKey{}, projectAccess{token: access.Token, project: access.Project}))
		r.Body = http.MaxBytesReader(w, r.Body, 512<<10)
		stream.ServeHTTP(w, r)
	})
	mux.Handle("/mcp", authenticated)
	mux.Handle("/project-mcp", authenticated)
	if c.HermesEnabled {
		mux.Handle("/hermes-mcp", generationMCP(c, authenticated))
	}
	return mux, nil
}

func validAuthority(s string) bool {
	if s == "" || strings.ContainsAny(s, "*/@?#\\ \t\r\n") {
		return false
	}
	u, e := url.Parse("http://" + s)
	if e != nil || u.Host != s || u.Hostname() == "" {
		return false
	}
	return true
}
func allowedAuthority(s string, hosts []string) bool {
	s = strings.ToLower(s)
	if !validAuthority(s) {
		return false
	}
	// A hostname-only entry permits any explicit local listening port; an
	// entry with a port is exact and never widens to other ports.
	host, _, err := net.SplitHostPort(s)
	return slices.ContainsFunc(hosts, func(h string) bool {
		return s == h || (err == nil && host == h && !strings.Contains(h, ":"))
	})
}
func allowedOrigin(r *http.Request, hosts []string) bool {
	values := r.Header.Values("Origin")
	if len(values) == 0 {
		return true
	}
	if len(values) != 1 {
		return false
	}
	u, e := url.Parse(values[0])
	return e == nil && (u.Scheme == "http" || u.Scheme == "https") && u.User == nil && u.Path == "" && u.RawQuery == "" && u.Fragment == "" && allowedAuthority(u.Host, hosts)
}

func boundedContext(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(ctx, 40*time.Second)
}

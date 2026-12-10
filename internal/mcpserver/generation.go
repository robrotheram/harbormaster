package mcpserver

import (
	"agent-workbench/internal/shared"
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
)

// Hermes clients can call only the project tool subset. The control plane
// verifies their live generation grants before the MCP server receives a call.
func generationMCP(c Config, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		if r.Method != "POST" || r.URL.RawQuery != "" || !allowedAuthority(r.Host, c.AllowedHosts) || !allowedOrigin(r, c.AllowedHosts) {
			http.Error(w, "forbidden", 403)
			return
		}
		auth := r.Header.Values("Authorization")
		if len(auth) != 1 || !strings.HasPrefix(auth[0], "Bearer ") || len(strings.TrimPrefix(auth[0], "Bearer ")) != 64 {
			http.Error(w, "unauthorized", 401)
			return
		}
		body, e := io.ReadAll(http.MaxBytesReader(w, r.Body, 512<<10))
		if e != nil {
			http.Error(w, "invalid body", 400)
			return
		}
		rpc, err := shared.PolicyJSON(body)
		if err != nil {
			http.Error(w, "invalid RPC", 400)
			return
		}
		switch method, _ := rpc["method"].(string); method {
		case "initialize", "notifications/initialized", "ping", "tools/list":
		case "tools/call":
			params, _ := rpc["params"].(map[string]any)
			name, _ := params["name"].(string)
			if !shared.ProjectToolAllowed(name) {
				http.Error(w, "forbidden tool", 403)
				return
			}
		default:
			http.Error(w, "forbidden method", 403)
			return
		}
		body, err = json.Marshal(rpc)
		if err != nil {
			http.Error(w, "invalid RPC", 400)
			return
		}
		forwarded := r.Clone(r.Context())
		forwarded.Body = io.NopCloser(bytes.NewReader(body))
		next.ServeHTTP(w, forwarded)
	})
}

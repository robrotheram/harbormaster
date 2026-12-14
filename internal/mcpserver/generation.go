package mcpserver

import (
	"agent-workbench/internal/shared"
	"bytes"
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
		body, ok := shared.ReadProjectRPC(w, r)
		if !ok {
			return
		}
		forwarded := r.Clone(r.Context())
		forwarded.Body = io.NopCloser(bytes.NewReader(body))
		next.ServeHTTP(w, forwarded)
	})
}

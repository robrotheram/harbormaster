package matrix

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"agent-workbench/assistant/protocol"
)

func TestLoginDevice(t *testing.T) {
	for _, tc := range []struct {
		name, user, token string
		redirect, wrong   bool
	}{
		{"dedicated", "@bot:example.org", "new-device", false, false},
		{"personal", "@member:example.org", "", false, true},
		{"redirect", "", "", true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var revoked atomic.Bool
			srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/_matrix/client/v3/login":
					var req map[string]string
					if json.NewDecoder(r.Body).Decode(&req) != nil || r.Method != "POST" || req["type"] != "m.login.token" || req["token"] != "one-use" || req["device_id"] != "" || req["initial_device_display_name"] != "Harbormaster" || r.Header.Get("Authorization") != "" {
						t.Error("invalid login request")
					}
					if tc.redirect {
						http.Redirect(w, r, "/unexpected", 307)
						return
					}
					json.NewEncoder(w).Encode(map[string]string{"access_token": "new-device", "device_id": "NEW", "user_id": tc.user})
				case "/_matrix/client/v3/logout":
					if r.Header.Get("Authorization") != "Bearer new-device" {
						t.Error("wrong logout token")
					}
					revoked.Store(true)
					w.Write([]byte("{}"))
				default:
					t.Error("unexpected endpoint")
				}
			}))
			defer srv.Close()
			result := loginDevice(t.Context(), protocol.MatrixLogin{ID: "test", Bot: "@bot:example.org", Homeserver: srv.URL, LoginToken: "one-use"}, srv.Client().Transport)
			if result.ID != "test" || result.WrongAccount != tc.wrong || revoked.Load() != tc.wrong || result.Token != tc.token {
				t.Fatal("incorrect device login result")
			}
		})
	}
}

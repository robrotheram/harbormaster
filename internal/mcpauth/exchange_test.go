package mcpauth

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"agent-workbench/internal/shared"
)

func TestExchangeScopesAndExpiry(t *testing.T) {
	now := time.Now().UTC()
	key, static := strings.Repeat("e", 32), strings.Repeat("m", 32)
	sign := strings.Repeat("s", 32)
	grant := strings.Repeat("g", 64)
	issued, err := shared.IssueProjectAccess(sign, "project_one", now.Add(30*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	h := Handler(key, sign, static, func(_ context.Context, value string) (string, error) {
		if value == grant {
			return "project_two", nil
		}
		return "project_two", errors.New("expired")
	}, func() time.Time { return now })
	for _, tc := range []struct {
		name, exchange, kind, credential, project string
		status                                    int
	}{
		{"default", key, "client", static, "default", 200},
		{"project", key, "client", issued, "project_one", 200},
		{"hermes", key, "hermes", grant, "project_two", 200},
		{"revoked", key, "hermes", strings.Repeat("r", 64), "", 401},
		{"service credential required", static, "client", static, "", 401},
		{"static token on worker route", key, "hermes", static, "", 401},
		{"unknown", key, "client", grant, "", 401},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body, _ := json.Marshal(map[string]string{"credential": tc.credential, "kind": tc.kind})
			r := httptest.NewRequest("POST", "/v1/mcp/exchange", strings.NewReader(string(body)))
			r.Header.Set("Authorization", "Bearer "+tc.exchange)
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			if w.Code != tc.status {
				t.Fatalf("status %d", w.Code)
			}
			if tc.status != 200 {
				return
			}
			var out struct {
				Project string `json:"project_id"`
				Token   string `json:"access_token"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
				t.Fatal(err)
			}
			project, err := shared.VerifyProjectAccess(sign, out.Token, now)
			if err != nil || project != tc.project || out.Project != project {
				t.Fatal("wrong project authority")
			}
			if tc.credential == issued && out.Token != issued {
				t.Fatal("exchange renewed existing token")
			}
			if _, err := shared.VerifyProjectAccess(sign, out.Token, now.Add(time.Minute)); err == nil {
				t.Fatal("credential exceeded allowed lifetime")
			}
		})
	}
}

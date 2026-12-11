package workspace

import (
	"agent-workbench/internal/shared"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDesignQuestionCallsInferenceWithoutTools(t *testing.T) {
	t.Parallel()
	for _, provider := range []string{"", "codex", "claude"} {
		t.Run(provider, func(t *testing.T) {
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var params map[string]any
				if json.NewDecoder(r.Body).Decode(&params) != nil || params["tools"] != nil || params["model"] != "test-model" || r.Header.Get("Authorization") != "Bearer inference-only-token" {
					t.Error("unexpected planning request")
				}
				payload, _ := json.Marshal(params)
				if !strings.Contains(string(payload), "offline-first") {
					t.Fatal("missing previous design turn")
				}
				answer := `{"proposal":"Sketch","brief":"Queue reports until reconnected","follow_up":"Who reviews conflicts?","diagram":{"title":"Offline reporting","nodes":[{"id":"app","kind":"service","label":"Carer app"},{"id":"db","kind":"store","label":"Visit records"}],"flows":[{"from":"app","to":"db","label":"Submit report"}]}}`
				switch provider {
				case "codex":
					if r.URL.Path != "/codex/responses" {
						t.Error(r.URL.Path)
					}
					fmt.Fprintf(w, "data: {\"type\":\"response.output_text.delta\",\"delta\":%q}\n\ndata: {\"type\":\"response.completed\"}\n\n", answer)
				case "claude":
					fmt.Fprintf(w, `{"content":[{"type":"text","text":%q}]}`, answer)
				default:
					fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, answer)
				}
			}))
			defer gateway.Close()
			m, err := New(Config{ID: "ws_design", HomeID: "home_test", Token: "test-workspace-token", Grants: shared.WorkerGrants{Inference: "inference-only-token"}, DataDir: t.TempDir(), InferenceURL: gateway.URL, DefaultProvider: provider, Model: "test-model", CodexModel: "test-model", ClaudeModel: "test-model"})
			if err != nil {
				t.Fatal(err)
			}
			defer m.Close()
			w := invoke(t, m.Handler(), "POST", "/v1/design-question", `{"question":"How do we retry?","scene":"[]","history":[{"question":"Can we use it offline?","reply":"Use an offline-first design."}]}`)
			var out shared.DesignReply
			if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &out) != nil || out.Proposal != "Sketch" || out.Diagram == nil || out.FollowUp == "" {
				t.Fatal(w.Code, w.Body.String())
			}
		})
	}
}

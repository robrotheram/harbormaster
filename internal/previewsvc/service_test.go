package previewsvc

import (
	"agent-workbench/internal/runtime/controllerclient"
	"agent-workbench/internal/shared"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

type testLifecycle struct{}

func (testLifecycle) Start(_ context.Context, ws *shared.Workspace) error {
	ws.State = "READY"
	return nil
}

func (testLifecycle) Stop(context.Context, *shared.Workspace) error { return nil }

func TestPromotionThroughControllerClient(t *testing.T) {
	const snapshot = "archived project"
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/workspaces/ws_retained/agent/v1/services/receipt", http.NotFound)
	mux.HandleFunc("GET /v1/workspaces/ws_coding/agent/v1/artifacts/artifact_one/content", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(snapshot))
	})
	mux.HandleFunc("POST /v1/workspaces/ws_retained/agent/v1/services", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Snapshot []byte
			Key      string `json:"idempotency_key"`
			TTL      int    `json:"ttl_seconds"`
			Source   string `json:"source_ref"`
		}
		if err := json.NewDecoder(r.Body).Decode(&in); err != nil || string(in.Snapshot) != snapshot ||
			in.Key != "retain-one" || in.TTL != 3600 || in.Source != "proj_one:ws_coding:artifact_one" {
			t.Errorf("unexpected promotion: %+v, %v", in, err)
		}
		w.WriteHeader(http.StatusCreated)
		w.Write([]byte(`{"id":"preview_one"}`))
	})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer controller-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		mux.ServeHTTP(w, r)
	}))
	defer server.Close()
	client := controllerclient.NewClient(server.URL, "controller-token")
	coding := shared.Workspace{ID: "ws_coding", ProjectID: "proj_one", HomeID: "home_coding", State: "READY"}
	retained := shared.Workspace{ID: "ws_retained", ProjectID: "proj_one", HomeID: "home_retained", State: "STOPPED"}
	svc := Service{Runtime: client, Lifecycle: testLifecycle{}}
	if _, err := svc.Retain(context.Background(), coding, &coding, "artifact_one", 3600, "retain-one"); err == nil {
		t.Fatal("same allocation admitted")
	}
	foreign := retained
	foreign.ProjectID = "proj_other"
	if _, err := svc.Retain(context.Background(), coding, &foreign, "artifact_one", 3600, "retain-one"); err == nil {
		t.Fatal("cross-project promotion admitted")
	}
	body, err := svc.Retain(context.Background(), coding, &retained, "artifact_one", 3600, "retain-one")
	if err != nil || string(body) != `{"id":"preview_one"}` {
		t.Fatalf("promotion result: %s, %v", body, err)
	}
}

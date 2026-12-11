package contracttest

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"agent-workbench/internal/runtime/controllerclient"
	"agent-workbench/internal/runtime/protocol"
)

func Capabilities(t *testing.T, h http.Handler, token, backend string, modes []string, branchSeed bool) {
	t.Helper()
	server := httptest.NewServer(h)
	defer server.Close()
	caps, err := controllerclient.NewClient(server.URL, token).Capabilities(t.Context())
	if err != nil || caps.ID != protocol.DevelopmentTemplate || caps.SchemaVersion != 1 || caps.Backend != backend || !slices.Equal(caps.NetworkModes, modes) || caps.BranchSeed != branchSeed {
		t.Fatalf("capabilities contract: %+v, %v", caps, err)
	}
}

func RejectOwnershipChanges(t *testing.T, original protocol.WorkspaceSpec, accepts func(protocol.WorkspaceSpec) bool) {
	t.Helper()
	changed := original
	changed.ProjectID = "proj_two"
	if accepts(changed) {
		t.Fatal("accepted project reassignment")
	}
	changed = original
	changed.HomeID = "home_other"
	if accepts(changed) {
		t.Fatal("accepted home reassignment")
	}
}

func RejectedGrant(t *testing.T, h http.Handler, serviceToken, grant string) {
	t.Helper()
	body, err := json.Marshal(map[string]string{"token": grant, "audience": "inference"})
	if err != nil {
		t.Fatal(err)
	}
	HTTP(t, h, HTTPCase{"revoked grant", "POST", "/v1/grants/verify", serviceToken, string(body), 403, "GRANT_REJECTED"})
}

func RequireVerifiedStart(t *testing.T, h http.Handler, token string, spec protocol.WorkspaceSpec) {
	t.Helper()
	body, err := json.Marshal(spec)
	if err != nil {
		t.Fatal(err)
	}
	HTTP(t, h, HTTPCase{"verified isolation required", "POST", "/v1/workspaces/ws_test/start", token, string(body), 503, ""})
}

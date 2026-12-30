package api

import (
	runtime "agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
)

type globalProfileRuntime struct {
	*embeddedRuntime
	mode   string
	policy shared.ConnectionPolicy
}

func (r *globalProfileRuntime) Inspect(ctx context.Context, id string) (shared.Observation, error) {
	o, e := r.embeddedRuntime.Inspect(ctx, id)
	o.ConnectionMode = r.mode
	return o, e
}
func (r *globalProfileRuntime) StartConfigured(ctx context.Context, id string, spec runtime.WorkspaceSpec) (shared.Observation, error) {
	r.mode = "restricted"
	if spec.ConnectionMode == "open" {
		r.mode = "open"
	}
	return r.embeddedRuntime.StartConfigured(ctx, id, spec)
}
func (r *globalProfileRuntime) ConfigureConnections(_ context.Context, _ string, p shared.ConnectionPolicy) error {
	r.policy = p
	return nil
}
func TestGlobalProfileVersioningAndWorkspaceAdoption(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	r := &globalProfileRuntime{embeddedRuntime: rt}
	s.Runtime = r
	result := request(t, s, "GET", "/v1/connection-profiles", "")
	checkStatus(t, result, 200)
	var defaults struct{ Items []shared.ConnectionProfile }
	decodeResponse(t, result, &defaults)
	if len(defaults.Items) != 4 {
		t.Fatal("missing seeded profiles")
	}
	result = request(t, s, "POST", "/v1/connection-profiles", `{"name":"Team development","description":"Shared tooling","policy":{"mode":"allowlist","destinations":["github.com:443"]},"revision":0}`)
	checkStatus(t, result, 201)
	var p shared.ConnectionProfile
	decodeResponse(t, result, &p)
	a, b := create(t, s, "linked-a"), create(t, s, "linked-b")
	for _, w := range []shared.Workspace{a, b} {
		result = request(t, s, "POST", "/v1/workspaces/"+w.ID+"/settings", `{"idle_timeout_minutes":60,"connection_profile_id":"`+p.ID+`"}`)
		checkStatus(t, result, 200)
	}
	result = request(t, s, "POST", "/v1/workspaces/"+a.ID+"/start", `{"idempotency_key":"start"}`)
	checkStatus(t, result, 200)
	result = request(t, s, "POST", "/v1/connection-profiles/"+p.ID, `{"name":"Team development","description":"Updated tooling","policy":{"mode":"allowlist","destinations":["github.com:443","registry.npmjs.org:443"]},"revision":1}`)
	checkStatus(t, result, 200)
	old, _ := s.Store.Workspace(context.Background(), a.ID)
	if old.ConnectionProfileRevision != 1 || len(old.Connections.Destinations) != 1 || len(r.policy.Destinations) != 1 {
		t.Fatal("global edit changed running policy silently")
	}
	// Internal accesses to running workspaces retain the applied policy snapshot.
	current, _ := s.Store.Workspace(context.Background(), a.ID)
	if err := s.Service.Start(context.Background(), &current); err != nil {
		t.Fatal(err)
	}
	if current.ConnectionProfileRevision != 1 || len(r.policy.Destinations) != 1 {
		t.Fatal("background access silently adopted global changes")
	}
	result = request(t, s, "POST", "/v1/connection-profiles/"+p.ID, `{"name":"Stale edit","policy":{"mode":"open","destinations":[]},"revision":1}`)
	checkStatus(t, result, 409)
	result = request(t, s, "POST", "/v1/workspaces/"+a.ID+"/start", `{"idempotency_key":"reopen"}`)
	checkStatus(t, result, 200)
	if len(r.policy.Destinations) != 2 || rt.starts != 1 {
		t.Fatal("ready reopen did not adopt latest profile without recreation")
	}
	result = request(t, s, "POST", "/v1/connection-profiles/"+p.ID, `{"name":"Team development","description":"Open","policy":{"mode":"open","destinations":[]},"revision":2}`)
	checkStatus(t, result, 200)
	result = request(t, s, "POST", "/v1/workspaces/"+a.ID+"/start", `{"idempotency_key":"needs-stop"}`)
	checkStatus(t, result, 409)
	old, _ = s.Store.Workspace(context.Background(), a.ID)
	if old.ConnectionProfileRevision != 2 || old.Connections.Mode != "allowlist" {
		t.Fatal("rejected update marked applied")
	}
	result = request(t, s, "POST", "/v1/workspaces/"+a.ID+"/stop", `{"idempotency_key":"stop"}`)
	checkStatus(t, result, 200)
	result = request(t, s, "POST", "/v1/workspaces/"+a.ID+"/start", `{"idempotency_key":"restart"}`)
	if result.Code != 200 || r.policy.Mode != "open" {
		t.Fatal("stopped restart failed to apply global open", result.Code, result.Body)
	}
	result = request(t, s, "POST", "/v1/workspaces/"+b.ID+"/settings", `{"idle_timeout_minutes":60,"connections":{"mode":"blocked","destinations":[]}}`)
	checkStatus(t, result, 200)
	detached, _ := s.Store.Workspace(context.Background(), b.ID)
	if detached.ConnectionProfileID != "" {
		t.Fatal("workspace could not detach")
	}
	restarted := New(s.Store, r, Config{Token: "control-token"})
	result = request(t, restarted, "GET", "/v1/connection-profiles", "")
	var list struct{ Items []shared.ConnectionProfile }
	decodeResponse(t, result, &list)
	found := false
	for _, current := range list.Items {
		if current.ID == p.ID && current.Revision == 3 {
			found = true
		}
	}
	if !found {
		t.Fatal("global edit did not persist")
	}
}
func TestGlobalProfileCreationAndValidation(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	result := request(t, s, "POST", "/v1/workspaces", `{"project_id":"default","name":"Global on create","agent_kind":"codex","idempotency_key":"global-create","connection_profile_id":"github"}`)
	checkStatus(t, result, 201)
	var w shared.Workspace
	decodeResponse(t, result, &w)
	if w.ConnectionProfileID != "github" || w.ConnectionProfileRevision != 1 || !w.EffectiveConnections().Allows("github.com:443") {
		t.Fatal("global profile not assigned at creation")
	}
	for _, body := range []string{`{"name":"","revision":0,"policy":{"mode":"blocked","destinations":[]}}`, `{"name":"Bad","revision":0,"policy":{"mode":"allowlist","destinations":["*.example.com:443"]}}`} {
		r := request(t, s, "POST", "/v1/connection-profiles", body)
		checkStatus(t, r, 400)
	}
}

func TestDeleteConnectionProfile(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	project := domainProject(t, s, "delete-profile")
	s.cfg.ProjectTokens = map[string]string{"project-profile-token": project.ID}
	path := "/v1/connection-profiles/github/delete"
	if got := domainRequest(t, s, "project-profile-token", "POST", path, `{"revision":1}`); got.Code != 403 {
		t.Fatalf("project credential deleted global profile: %d", got.Code)
	}
	for _, body := range []string{`{}`, `{"revision":0}`, `{"revision":-1}`} {
		checkStatus(t, request(t, s, "POST", path, body), 400)
	}
	checkStatus(t, request(t, s, "POST", path, `{"revision":2}`), 409)
	w := create(t, s, "delete-linked")
	checkStatus(t, request(t, s, "POST", "/v1/workspaces/"+w.ID+"/settings", `{"idle_timeout_minutes":60,"connection_profile_id":"github"}`), 200)
	if got := request(t, s, "POST", path, `{"revision":1}`); got.Code != 409 || !strings.Contains(got.Body.String(), "CONNECTION_PROFILE_IN_USE") {
		t.Fatal(got.Code, got.Body)
	}
	checkStatus(t, request(t, s, "POST", "/v1/workspaces/"+w.ID+"/settings", `{"idle_timeout_minutes":60,"connection_profile_id":"blocked"}`), 200)
	checkStatus(t, request(t, s, "POST", path, `{"revision":1}`), 200)
	profiles, err := s.Store.ConnectionProfiles(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range profiles {
		if p.ID == "github" {
			t.Fatal("deleted profile still listed")
		}
	}
	checkStatus(t, request(t, s, "POST", path, `{"revision":1}`), 409)
}

func TestDevelopmentProfileRequiresSelection(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	r := &globalProfileRuntime{embeddedRuntime: rt}
	s.Runtime = r
	w := create(t, s, "development-profile")
	if w.EffectiveConnections().Mode != "blocked" {
		t.Fatal("new workspace must block external connections by default")
	}
	base := "/v1/workspaces/" + w.ID
	checkStatus(t, request(t, s, "POST", base+"/settings", `{"idle_timeout_minutes":60,"connection_profile_id":"custom"}`), 200)
	checkStatus(t, request(t, s, "POST", base+"/start", `{"idempotency_key":"start"}`), 200)
	if !r.policy.Allows("index.crates.io:443") || !r.policy.Allows("files.pythonhosted.org:443") || r.policy.Allows("example.com:443") {
		t.Fatal("runtime did not receive the development allowlist")
	}
}

func TestCombinedConnectionProfiles(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	r := &globalProfileRuntime{embeddedRuntime: rt}
	s.Runtime = r
	ctx := t.Context()
	team := shared.ConnectionProfile{ID: "team", Name: "Team tools", Revision: 1,
		Policy: shared.ConnectionPolicy{Mode: "allowlist", Destinations: []string{"github.com:443", "tools.example.org:443"}}}
	if err := s.Store.SaveConnectionProfile(ctx, team, 0); err != nil {
		t.Fatal(err)
	}

	createBody := `{"idempotency_key":"combined","connection_profile_ids":["team","custom"]}`
	w := doJSON[shared.Workspace](t, s, "POST", "/v1/workspaces", createBody, 201)
	if !slices.Equal(w.ConnectionProfileIDs, []string{"custom", "team"}) || w.ConnectionProfileID != "" ||
		w.ConnectionProfileRevisions["team"] != 1 || w.ConnectionProfileRevisions["custom"] != 1 ||
		len(w.Connections.Destinations) != 65 || !w.Connections.Allows("tools.example.org:443") {
		t.Fatalf("combined worker = %+v", w)
	}
	checkStatus(t, request(t, s, "POST", "/v1/workspaces", `{"idempotency_key":"combined","connection_profile_ids":["custom","team"]}`), 200)
	checkStatus(t, request(t, s, "POST", "/v1/workspaces", `{"idempotency_key":"combined","connection_profile_id":"custom"}`), 409)
	base := "/v1/workspaces/" + w.ID
	for _, id := range w.ConnectionProfileIDs {
		checkStatus(t, request(t, s, "POST", "/v1/connection-profiles/"+id+"/delete", `{"revision":1}`), 409)
	}
	checkStatus(t, request(t, s, "POST", base+"/start", `{"idempotency_key":"start"}`), 200)
	if !r.policy.Allows("tools.example.org:443") || !r.policy.Allows("pypi.org:443") || r.policy.Allows("tools.example.org:80") {
		t.Fatalf("unexpected runtime policy: %+v", r.policy)
	}
	team.Revision++
	team.Policy.Destinations = []string{"new.example.org:443"}
	if err := s.Store.SaveConnectionProfile(ctx, team, 1); err != nil {
		t.Fatal(err)
	}
	current, err := s.Store.Workspace(ctx, w.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Service.Start(ctx, &current); err != nil || r.policy.Allows("new.example.org:443") {
		t.Fatal("background access changed the applied policy", err)
	}
	updated := doJSON[shared.Workspace](t, s, "POST", base+"/start", `{"idempotency_key":"refresh"}`, 200)
	if updated.ConnectionProfileRevisions["team"] != 2 || updated.ConnectionProfileRevisions["custom"] != 1 ||
		r.policy.Allows("tools.example.org:443") || !r.policy.Allows("new.example.org:443") {
		t.Fatal("reopen did not refresh both profiles", updated)
	}

	team.Revision++
	team.Policy = shared.ConnectionPolicy{Mode: "open"}
	if err := s.Store.SaveConnectionProfile(ctx, team, 2); err != nil {
		t.Fatal(err)
	}
	readiness := request(t, s, "GET", base+"/start-readiness", "")
	checkStatus(t, readiness, 200)
	if !strings.Contains(readiness.Body.String(), "INVALID_CONNECTION_PROFILE") {
		t.Fatal("readiness missed incompatible profiles", readiness.Body)
	}
	checkStatus(t, request(t, s, "POST", base+"/start", `{"idempotency_key":"incompatible"}`), 400)
	stored, err := s.Store.Workspace(ctx, w.ID)
	if err != nil || stored.ConnectionProfileRevisions["team"] != 2 || !stored.Connections.Allows("new.example.org:443") || r.policy.Mode != "allowlist" {
		t.Fatal("failed resolution changed the applied snapshot", err)
	}
	reduced := doJSON[shared.Workspace](t, s, "POST", base+"/settings", `{"idle_timeout_minutes":60,"connection_profile_ids":["github"]}`, 200)
	if reduced.ConnectionProfileID != "github" || len(reduced.ConnectionProfileIDs) != 0 || len(reduced.ConnectionProfileRevisions) != 0 || r.policy.Allows("new.example.org:443") {
		t.Fatal("removing a profile left stale references or access", reduced)
	}
	checkStatus(t, request(t, s, "POST", "/v1/connection-profiles/team/delete", `{"revision":3}`), 200)
	checkStatus(t, request(t, s, "POST", base+"/settings", `{"idle_timeout_minutes":60,"connection_profile_ids":["github","custom"]}`), 200)
	detached := doJSON[shared.Workspace](t, s, "POST", base+"/settings", `{"idle_timeout_minutes":60,"connections":{"mode":"blocked","destinations":[]}}`, 200)
	if len(detached.SelectedConnectionProfileIDs()) != 0 || len(detached.ConnectionProfileRevisions) != 0 || r.policy.Mode != "blocked" {
		t.Fatal("inline policy did not detach all profiles", detached)
	}
}

func TestCombinedProfileValidation(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	worker := create(t, s, "profile-validation")
	path := "/v1/workspaces/" + worker.ID + "/settings"
	extra := shared.ConnectionProfile{ID: "extra", Name: "Extra", Revision: 1, Policy: shared.ConnectionPolicy{Mode: "allowlist"}}
	for i := 0; i < 64; i++ {
		extra.Policy.Destinations = append(extra.Policy.Destinations, fmt.Sprintf("host-%d.example.org:443", i))
	}
	if err := s.Store.SaveConnectionProfile(t.Context(), extra, 0); err != nil {
		t.Fatal(err)
	}
	for _, fields := range []string{
		`"connection_profile_ids":["github","missing"]`,
		`"connection_profile_ids":["github","github"]`,
		`"connection_profile_ids":["github",""]`,
		`"connection_profile_ids":["github","open"]`,
		`"connection_profile_ids":["blocked","github"]`,
		`"connection_profile_ids":["github"],"connection_profile_id":"open"`,
		`"connection_profile_ids":["custom","extra"]`,
	} {
		checkStatus(t, request(t, s, "POST", path, `{"idle_timeout_minutes":30,`+fields+`}`), 400)
		checkStatus(t, request(t, s, "POST", "/v1/workspaces", `{"idempotency_key":"invalid",`+fields+`}`), 400)
	}
	checkStatus(t, request(t, s, "POST", path, `{"idle_timeout_minutes":30,"connection_profile_ids":["github"],"connections":{"mode":"open"}}`), 400)
	checkStatus(t, request(t, s, "POST", "/v1/workspaces", `{"project_agent":true,"connection_profile_ids":["github"]}`), 400)
	s.cfg.ProjectTokens = map[string]string{"profile-member": "default"}
	checkStatus(t, domainRequest(t, s, "profile-member", "POST", path, `{"idle_timeout_minutes":30,"connection_profile_ids":["open"]}`), 403)
	checkStatus(t, domainRequest(t, s, "profile-member", "POST", path, `{"idle_timeout_minutes":30,"connection_profile_ids":["github","custom"]}`), 200)
}

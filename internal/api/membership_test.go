package api

import (
	"agent-workbench/internal/shared"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func humanRequest(t *testing.T, s *Server, email, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	id := "user_" + strings.NewReplacer("@", "_", ".", "_").Replace(email)
	token, err := shared.IssueHumanAccess(s.cfg.Token, shared.HumanIdentity{ID: id, Email: email}, s.now().Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	return domainRequest(t, s, token, method, path, body)
}

func addProjectMembers(t *testing.T, s *Server, project string, emails ...string) {
	t.Helper()
	root := "/v1/projects/" + project
	for _, email := range emails {
		invite := fmt.Sprintf(`{"email":%q,"role":"member","revision":0,"action":"invite"}`, email)
		checkStatus(t, request(t, s, "POST", root+"/members", invite), 200)
		checkStatus(t, humanRequest(t, s, email, "POST", root+"/accept-invitation", `{"revision":1}`), 200)
	}
}

func TestExplicitMembershipInvitationAcceptanceAndRevocation(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	project := domainProject(t, s, "members")
	path := "/v1/projects/" + project.ID
	// Signing in alone grants neither discovery nor direct project access.
	if got := humanRequest(t, s, "alice@example.com", "GET", "/v1/projects", ""); got.Code != 200 || strings.Contains(got.Body.String(), project.ID) {
		t.Fatal(got.Code, got.Body)
	}
	if got := humanRequest(t, s, "alice@example.com", "GET", "/v1/work-items?project_id="+project.ID, ""); got.Code != 404 {
		t.Fatal(got.Code, got.Body)
	}
	invite := `{"email":"alice@example.com","role":"admin","revision":0,"action":"invite"}`
	checkStatus(t, request(t, s, "POST", path+"/members", invite), 200)
	if got := humanRequest(t, s, "bob@example.com", "POST", path+"/accept-invitation", `{"revision":1}`); got.Code != 409 {
		t.Fatal("foreign invite", got.Code, got.Body)
	}
	if got := humanRequest(t, s, "alice@example.com", "GET", "/v1/project-invitations", ""); got.Code != 200 || !strings.Contains(got.Body.String(), project.ID) {
		t.Fatal(got.Code, got.Body)
	}
	if got := humanRequest(t, s, "alice@example.com", "POST", path+"/accept-invitation", `{"revision":1}`); got.Code != 200 {
		t.Fatal(got.Code, got.Body)
	}
	if got := humanRequest(t, s, "alice@example.com", "GET", "/v1/projects", ""); got.Code != 200 || !strings.Contains(got.Body.String(), project.ID) {
		t.Fatal(got.Code, got.Body)
	}
	if got := humanRequest(t, s, "alice@example.com", "POST", path+"/members", `{"email":"alice@example.com","role":"admin","revision":2,"action":"revoke"}`); got.Code != 409 {
		t.Fatal("last admin", got.Code, got.Body)
	}
	if got := humanRequest(t, s, "alice@example.com", "POST", path+"/members", `{"email":"bob@example.com","role":"member","revision":0,"action":"invite"}`); got.Code != 200 {
		t.Fatal(got.Code, got.Body)
	}
	if got := humanRequest(t, s, "bob@example.com", "POST", path+"/accept-invitation", `{"revision":1}`); got.Code != 200 {
		t.Fatal(got.Code, got.Body)
	}
	if got := humanRequest(t, s, "bob@example.com", "POST", path+"/members", invite); got.Code != 403 {
		t.Fatal("member managed roster", got.Code)
	}
	if got := humanRequest(t, s, "alice@example.com", "POST", path+"/members", `{"email":"bob@example.com","role":"member","revision":2,"action":"revoke"}`); got.Code != 200 {
		t.Fatal(got.Code, got.Body)
	}
	if got := humanRequest(t, s, "bob@example.com", "GET", path+"/members", ""); got.Code != 404 {
		t.Fatal("revoked access", got.Code, got.Body)
	}
	if got := humanRequest(t, s, "bob@example.com", "POST", path+"/accept-invitation", `{"revision":1}`); got.Code != 409 {
		t.Fatal("replay revived member", got.Code)
	}
}
func TestHumanProjectCreationIsOwnedAndRetriesAreIdentityScoped(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	body := `{"name":"Private project","idempotency_key":"same-key"}`
	ids := map[string]string{}
	for _, email := range []string{"alice@example.com", "bob@example.com"} {
		got := humanRequest(t, s, email, "POST", "/v1/projects", body)
		checkStatus(t, got, 201)
		var p shared.Project
		decodeResponse(t, got, &p)
		ids[email] = p.ID
		got = humanRequest(t, s, email, "GET", "/v1/projects/"+p.ID+"/members", "")
		if got.Code != 200 || !strings.Contains(got.Body.String(), `"can_manage":true`) {
			t.Fatal(got.Code, got.Body)
		}
		got = humanRequest(t, s, email, "POST", "/v1/projects", body)
		checkStatus(t, got, 200)
	}
	if ids["alice@example.com"] == ids["bob@example.com"] {
		t.Fatal("cross-user retry collision")
	}
	got := humanRequest(t, s, "bob@example.com", "POST", "/v1/board", fmt.Sprintf(`{"project_id":%q,"title":"Unauthorized","kind":"software","idempotency_key":"create"}`, ids["alice@example.com"]))
	checkStatus(t, got, 404)
}

func TestMembersCannotExecuteInCrossProjectSharedWorkerMode(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	s.cfg.SharedWorkspaceID = "ws_shared"
	for _, path := range []string{"/v1/workspaces/ws_shared/start", "/v1/work-items/work_one/continue", "/v1/board/work_one/start"} {
		got := humanRequest(t, s, "alice@example.com", "POST", path, `{}`)
		if got.Code != 409 || !strings.Contains(got.Body.String(), "PROJECT_ISOLATED_WORKERS_REQUIRED") {
			t.Fatal(path, got.Code, got.Body)
		}
	}
}

func TestControllerHandoffAndAssignedReviewerAreEnforced(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	work := boardWork(t, s)
	root := "/v1/work-items/" + work.ID
	for _, email := range []string{"alice@example.com", "bob@example.com"} {
		got := request(t, s, "POST", "/v1/projects/default/members", fmt.Sprintf(`{"email":%q,"role":"member","revision":0,"action":"invite"}`, email))
		checkStatus(t, got, 200)
		got = humanRequest(t, s, email, "POST", "/v1/projects/default/accept-invitation", `{"revision":1}`)
		checkStatus(t, got, 200)
	}
	created := humanRequest(t, s, "bob@example.com", "POST", "/v1/workspaces", `{"project_id":"default","idempotency_key":"bob"}`)
	checkStatus(t, created, 201)
	var worker shared.Workspace
	decodeResponse(t, created, &worker)
	initial := work
	work.WorkspaceID = worker.ID
	if err := s.workRepository().ReplaceWork(t.Context(), initial, work); err != nil {
		t.Fatal(err)
	}
	claim := `{"project_id":"default","controller_id":"user_alice_example_com","reviewer_id":"user_alice_example_com","expected_controller_id":"","expected_reviewer_id":"","expected_attempt_id":""}`
	if got := humanRequest(t, s, "alice@example.com", "POST", root+"/responsibility", claim); got.Code != 200 {
		t.Fatal(got.Code, got.Body)
	}
	if got := humanRequest(t, s, "bob@example.com", "POST", root+"/run", `{"project_id":"default","idempotency_key":"forbidden"}`); got.Code != 403 {
		t.Fatal("noncontroller ran", got.Code, got.Body)
	}
	if got := humanRequest(t, s, "bob@example.com", "POST", root+"/archive", `{"project_id":"default","archived":true}`); got.Code != 403 {
		t.Fatal("noncontroller archived thread", got.Code, got.Body)
	}
	handoff := `{"project_id":"default","controller_id":"user_bob_example_com","reviewer_id":"user_alice_example_com","expected_controller_id":"user_alice_example_com","expected_reviewer_id":"user_alice_example_com","expected_attempt_id":""}`
	if got := humanRequest(t, s, "alice@example.com", "POST", root+"/responsibility", handoff); got.Code != 200 {
		t.Fatal(got.Code, got.Body)
	}
	if got := humanRequest(t, s, "alice@example.com", "POST", root+"/run", `{"project_id":"default","idempotency_key":"old-controller"}`); got.Code != 403 {
		t.Fatal(got.Code, got.Body)
	}
	got := humanRequest(t, s, "bob@example.com", "POST", root+"/run", `{"project_id":"default","idempotency_key":"new-controller"}`)
	checkStatus(t, got, 403)
	// The legacy file has no known author. Publish a shared board description
	// and start a new run from that description.
	board := "/v1/board/" + work.ID
	checkStatus(t, humanRequest(t, s, "bob@example.com", "POST", board, `{"project_id":"default","title":"Verify files","description":"Check archive integrity","revision":0}`), 200)
	got = humanRequest(t, s, "bob@example.com", "POST", board+"/start", `{"project_id":"default","revision":1}`)
	checkStatus(t, got, 202)
	var attempt shared.WorkAttempt
	decodeResponse(t, got, &attempt)
	// Simulate recorded worker completion without involving a live runtime.
	repo := s.workRepository()
	work, err := repo.Work(t.Context(), "default", work.ID)
	if err != nil {
		t.Fatal(err)
	}
	attempt, err = repo.Attempt(t.Context(), "default", work.ID, attempt.ID)
	if err != nil {
		t.Fatal(err)
	}
	work.State = "awaiting_review"
	attempt.State = "awaiting_review"
	raw, _ := json.Marshal(work)
	if _, err := s.Store.DB.Exec(`UPDATE work_items SET metadata=$1 WHERE id=$2`, string(raw), work.ID); err != nil {
		t.Fatal(err)
	}
	raw, _ = json.Marshal(attempt)
	if _, err := s.Store.DB.Exec(`UPDATE work_attempts SET metadata=$1,active_workspace=NULL WHERE id=$2`, string(raw), attempt.ID); err != nil {
		t.Fatal(err)
	}
	decision := fmt.Sprintf(`{"project_id":"default","accepted":true,"expected_attempt_id":%q}`, attempt.ID)
	if got := humanRequest(t, s, "bob@example.com", "POST", root+"/review", decision); got.Code != 403 {
		t.Fatal("wrong reviewer", got.Code, got.Body)
	}
	missingFeedback := fmt.Sprintf(`{"project_id":"default","accepted":false,"expected_attempt_id":%q}`, attempt.ID)
	if got := humanRequest(t, s, "alice@example.com", "POST", root+"/review", missingFeedback); got.Code != 400 || !strings.Contains(got.Body.String(), "REVIEW_FEEDBACK_REQUIRED") {
		t.Fatal(got.Code, got.Body)
	}
	withFeedback := fmt.Sprintf(`{"project_id":"default","accepted":false,"expected_attempt_id":%q,"feedback":"Verify archive checksums."}`, attempt.ID)
	if got := humanRequest(t, s, "alice@example.com", "POST", root+"/review", withFeedback); got.Code != 200 {
		t.Fatal(got.Code, got.Body)
	}
	got = humanRequest(t, s, "bob@example.com", "GET", root+"/attempts?project_id=default", "")
	if !strings.Contains(got.Body.String(), `"reviewed_by":"user_alice_example_com"`) || !strings.Contains(got.Body.String(), `"review_feedback":"Verify archive checksums."`) {
		t.Fatal("missing review attribution", got.Body)
	}
}

func TestSharedWorkerMembersManageOnlyTheirOwnSubscriptions(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	s.cfg.SharedWorkspaceID = "ws_shared"
	body := fmt.Sprintf(`{"name":"Personal Claude","provider":"claude","auth":{"claudeAiOauth":{"accessToken":"sk-ant-oat-test-secret","expiresAt":%d,"scopes":["user:inference"]}}}`, s.now().Add(time.Hour).UnixMilli())
	created := humanRequest(t, s, "alice@example.com", "POST", "/v1/subscriptions", body)
	checkStatus(t, created, 200)
	var saved struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(created.Body.Bytes(), &saved); err != nil || saved.ID == "" {
		t.Fatal(created.Body)
	}
	for _, email := range []string{"alice@example.com", "bob@example.com"} {
		got := humanRequest(t, s, email, "GET", "/v1/subscriptions", "")
		if got.Code != 200 || strings.Contains(got.Body.String(), "test-secret") {
			t.Fatal(got.Code, got.Body)
		}
		if strings.Contains(got.Body.String(), saved.ID) != (email == "alice@example.com") {
			t.Fatal("cross-user subscription listing", got.Body)
		}
	}
	for _, suffix := range []string{"", "/delete"} {
		got := humanRequest(t, s, "bob@example.com", "POST", "/v1/subscriptions/"+saved.ID+suffix, `{"name":"Stolen"}`)
		checkStatus(t, got, 404)
	}
	for _, action := range []string{"load", "unload"} {
		got := humanRequest(t, s, "alice@example.com", "POST", "/v1/workspaces/ws_shared/subscription/"+action, `{}`)
		if got.Code != 409 || !strings.Contains(got.Body.String(), "PROJECT_ISOLATED_WORKERS_REQUIRED") {
			t.Fatal("shared worker access", got.Code, got.Body)
		}
	}
	for _, suffix := range []string{"", "/delete"} {
		got := humanRequest(t, s, "alice@example.com", "POST", "/v1/subscriptions/"+saved.ID+suffix, `{"name":"Renamed"}`)
		checkStatus(t, got, 200)
	}
}

func TestHostedPlatformAdmin(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	const admin = "operator@example.com"
	s.cfg.PlatformAdminEmails = map[string]bool{admin: true}
	project := domainProject(t, s, "outside-membership")
	for _, tc := range []struct {
		email   string
		allowed bool
	}{{admin, true}, {"member@example.com", false}} {
		projects := humanRequest(t, s, tc.email, "GET", "/v1/projects", "")
		if projects.Code != 200 || strings.Contains(projects.Body.String(), project.ID) != tc.allowed {
			t.Fatalf("project visibility for %s: %s", tc.email, projects.Body)
		}
		members := humanRequest(t, s, tc.email, "GET", "/v1/projects/"+project.ID+"/members", "")
		if (members.Code == 200) != tc.allowed {
			t.Fatalf("member list for %s: %d", tc.email, members.Code)
		}
		profile := humanRequest(t, s, tc.email, "POST", "/v1/connection-profiles", `{"name":"Hosted profile","policy":{"mode":"blocked"}}`)
		if tc.allowed && profile.Code != 201 || !tc.allowed && profile.Code != 403 {
			t.Fatalf("profile creation for %s: %d %s", tc.email, profile.Code, profile.Body)
		}
	}
	// A hosted browser operator cannot mint long-lived project credentials.
	if got := humanRequest(t, s, admin, "POST", "/v1/projects/"+project.ID+"/agent-access", `{}`); got.Code != 403 {
		t.Fatalf("agent access: %d", got.Code)
	}
}

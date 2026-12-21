package api

import (
	"fmt"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
)

func TestWorkChatIsPrivateAcrossProjectAndControllerChanges(t *testing.T) {
	t.Parallel()
	const alice, bob = "alice@example.com", "bob@example.com"
	s, _, project := capacityProject(t, alice, bob)
	create := humanRequest(t, s, alice, "POST", "/v1/work-items", fmt.Sprintf(`{"project_id":%q,"instruction":"Private first request by Alice","kind":"software","idempotency_key":"private-work"}`, project))
	checkStatus(t, create, 201)
	var work shared.WorkItem
	decodeResponse(t, create, &work)
	root := "/v1/work-items/" + work.ID
	q := "?project_id=" + project
	checkStatus(t, humanRequest(t, s, bob, "GET", root+q, ""), 404)
	for _, path := range []string{"/v1/work-items", "/v1/board"} {
		drafts := humanRequest(t, s, bob, "GET", path+q, "")
		checkStatus(t, drafts, 200)
		if strings.Contains(drafts.Body.String(), work.ID) {
			t.Fatal("unpublished thread appeared in the project", drafts.Body)
		}
	}
	run := fmt.Sprintf(`{"project_id":%q,"idempotency_key":"run-once"}`, project)
	checkStatus(t, humanRequest(t, s, alice, "POST", root+"/run", run), 202)
	work = waitWorkReview(t, s, project, work.ID)
	attempt := root + "/attempts/" + work.LatestAttemptID
	checkStatus(t, humanRequest(t, s, alice, "GET", root+"/instruction"+q, ""), 200)
	checkStatus(t, humanRequest(t, s, alice, "GET", attempt+"/history"+q, ""), 200)
	for _, path := range []string{"/v1/work-items", root, "/v1/board", root + "/attempts"} {
		result := humanRequest(t, s, bob, "GET", path+q, "")
		checkStatus(t, result, 200)
		payload := result.Body.String()
		if !strings.Contains(payload, `"chat_access":"outputs"`) || strings.Contains(payload, "Private first") || strings.Contains(payload, "work-requests/") || strings.Contains(payload, "chat_owner_id") {
			t.Fatalf("unsafe shared metadata at %s: %s", path, payload)
		}
	}
	checkDenied := func() {
		t.Helper()
		for _, path := range []string{root + "/instruction" + q, root + "/instruction" + q + "&revision=first", attempt + "/history" + q, attempt + "/history/events" + q, attempt + "/result" + q} {
			checkStatus(t, humanRequest(t, s, bob, "GET", path, ""), 404)
		}
	}
	checkDenied()
	audit := "/v1/projects/" + project + "/audit-history"
	checkStatus(t, humanRequest(t, s, bob, "GET", audit, ""), 403)
	s.cfg.ProjectTokens = map[string]string{"automation": project}
	checkStatus(t, domainRequest(t, s, "automation", "GET", audit, ""), 403)
	checkStatus(t, domainRequest(t, s, "automation", "GET", attempt+"/history"+q, ""), 404)
	s.Reconcile(t.Context())
	const admin = "auditor@example.com"
	members := "/v1/projects/" + project
	checkStatus(t, request(t, s, "POST", members+"/members", `{"email":"auditor@example.com","role":"admin","revision":0,"action":"invite"}`), 200)
	checkStatus(t, humanRequest(t, s, admin, "POST", members+"/accept-invitation", `{"revision":1}`), 200)
	checkStatus(t, humanRequest(t, s, admin, "GET", attempt+"/history"+q, ""), 404)
	audited := humanRequest(t, s, admin, "GET", audit, "")
	checkStatus(t, audited, 200)
	if !strings.Contains(audited.Body.String(), "Private first request by Alice") || !strings.Contains(audited.Body.String(), `"owner_id":"user_alice_example_com"`) {
		t.Fatal("admin audit missing private prompt")
	}
	handoff := fmt.Sprintf(`{"project_id":%q,"controller_id":"user_bob_example_com","expected_controller_id":"user_alice_example_com","expected_attempt_id":%q}`, project, work.LatestAttemptID)
	checkStatus(t, humanRequest(t, s, alice, "POST", root+"/responsibility", handoff), 200)
	checkDenied()
	checkStatus(t, humanRequest(t, s, bob, "POST", root+"/run", strings.Replace(run, "run-once", "retry-prior", 1)), 403)
	prompt := fmt.Sprintf(`{"project_id":%q,"instruction":"My fresh request","expected_attempt_id":%q,"idempotency_key":"fresh"}`, project, work.LatestAttemptID)
	next := humanRequest(t, s, bob, "POST", root+"/continue", prompt)
	checkStatus(t, next, 202)
	var revision shared.WorkAttempt
	decodeResponse(t, next, &revision)
	if revision.WorkspaceID == work.WorkspaceID || revision.ChatAccess != "owner" {
		t.Fatal("new controller did not get a separate conversation", revision)
	}
	waitWorkReview(t, s, project, work.ID)
	first := humanRequest(t, s, bob, "GET", root+"/instruction"+q+"&revision=first", "")
	checkStatus(t, first, 200)
	if !strings.Contains(first.Body.String(), `"instruction":"My fresh request"`) {
		t.Fatal("inherited a previous chat", first.Body.String())
	}
	checkStatus(t, humanRequest(t, s, alice, "GET", root+"/attempts/"+revision.ID+"/history"+q, ""), 404)
	checkStatus(t, humanRequest(t, s, alice, "GET", attempt+"/history"+q, ""), 200)
	checkStatus(t, humanRequest(t, s, bob, "GET", attempt+"/result"+q, ""), 404)
}

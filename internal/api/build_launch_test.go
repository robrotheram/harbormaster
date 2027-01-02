package api

import (
	"fmt"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

// Mirror the dashboard's draft setup and first message, whether sent
// immediately, after a feature link, or later from an empty workspace.
func TestBuildLaunch(t *testing.T) {
	for _, tc := range []struct{ mode, kind string }{
		{"standalone", "software"},
		{"linked", "software"},
		{"selected model", "software"},
		{"model chosen on first send", "software"},
		{"desktop", shared.WorkKindDesktop},
		{"data science", shared.WorkKindDataScience},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			t.Parallel()
			const alice, bob = "alice@example.com", "bob@example.com"
			s, rt, project := capacityProject(t, alice, bob)
			root := "/v1/projects/" + project
			call := func(method, path, body string, status int) *httptest.ResponseRecorder {
				t.Helper()
				w := humanRequest(t, s, alice, method, path, body)
				checkStatus(t, w, status)
				return w
			}
			var feature store.Feature
			if tc.mode == "linked" {
				create := `{"action":"create","idempotency_key":"checkout","brief":{"title":"Guest checkout","example":"Pay without signing in","risk":"local","services":[],"test_services":[],"contracts":[]}}`
				decodeResponse(t, call("POST", root+"/features", create, 201), &feature)
			}

			var model, selection string
			if tc.mode == "selected model" || tc.mode == "model chosen on first send" {
				useModelCatalog(rt.embeddedRuntime, false)
				s.cfg.RequireAgentSelection = true
				if tc.mode == "selected model" {
					model = `,"provider":"codex","model":"first-model"`
				}
				selection = `,"selection":{"provider":"codex","model":"first-model"}`
			}
			create := fmt.Sprintf(`{"project_id":%q,"workspace_id":"","kind":%q,"empty_thread":true%s,"presentation":"interactive-v1","idempotency_key":"00000000-0000-4000-8000-000000000001"}`, project, tc.kind, model)
			var draft shared.WorkItem
			decodeResponse(t, call("POST", "/v1/work-items", create, 201), &draft)
			if draft.ID == "" || draft.ProjectID != project || draft.State != "draft" || draft.LatestAttemptID != "" || draft.WorkspaceID == "" || !draft.AutomaticWorker || draft.ChatAccess != "owner" || draft.ControllerID != "user_alice_example_com" {
				t.Fatalf("expected a private draft on Alice's project agent, got %+v", draft)
			}
			const spaceID = "ff83246d-23f2-4e90-bc25-ed28354a9021"
			attach := fmt.Sprintf(`{"id":%q,"name":"Checkout experiments","work":%q}`, spaceID, draft.ID)
			for range 2 {
				var space store.BuildSpace
				decodeResponse(t, call("POST", root+"/build-spaces", attach, 200), &space)
				if space.ID != spaceID || !slices.Equal(space.WorkIDs, []string{draft.ID}) {
					t.Fatalf("unexpected draft attachment: %+v", space)
				}
			}
			instruction := "Implement the checkout button"
			if tc.mode == "linked" {
				link := fmt.Sprintf(`{"id":%q,"revision":%d,"action":"link","work":%q}`, feature.ID, feature.Revision, draft.ID)
				var linked store.Feature
				decodeResponse(t, call("POST", root+"/features", link, 200), &linked)
				if linked.ID != feature.ID || linked.ProjectID != project || linked.Stage != "building" || !slices.Equal(linked.WorkIDs, []string{draft.ID}) {
					t.Fatalf("feature did not claim the existing thread: %+v", linked)
				}
				// If the link succeeded but its response was lost, launchBuild
				// reconciles against the feature list before sending.
				var current struct{ Items []store.Feature }
				decodeResponse(t, call("GET", root+"/features", "", 200), &current)
				if len(current.Items) != 1 || current.Items[0].ID != feature.ID || current.Items[0].Brief != feature.Brief || !slices.Equal(current.Items[0].WorkIDs, linked.WorkIDs) {
					t.Fatalf("could not recover the feature link: %+v", current)
				}
				instruction += "\n\n## Feature brief 1 · Guest checkout\n\nExpected behavior\nPay without signing in\n\nOut of scope\nNone specified\n\nServices to edit\nNone specified\n\nRisk\nlocal"
			}
			if rt.starts != 0 {
				t.Fatal("draft setup started compute before the first message")
			}
			work := "/v1/work-items/" + draft.ID
			send := fmt.Sprintf(`{"project_id":%q,"instruction":%q%s,"presentation":"interactive-v1","expected_attempt_id":"","idempotency_key":"00000000-0000-4000-8000-000000000002"}`, project, instruction, selection)
			var attempt shared.WorkAttempt
			decodeResponse(t, call("POST", work+"/continue", send, 202), &attempt)
			if attempt.ID == "" || attempt.WorkItemID != draft.ID || attempt.WorkspaceID != draft.WorkspaceID || attempt.ChatAccess != "owner" || attempt.ParentAttemptID != "" {
				t.Fatalf("unexpected first attempt: %+v", attempt)
			}
			var retry shared.WorkAttempt
			decodeResponse(t, call("POST", work+"/continue", send, 200), &retry)
			if retry.ID != attempt.ID {
				t.Fatal("lost response caused a second launch")
			}
			if selection != "" {
				// The embedded model catalogue exercises selection up to dispatch.
				// Executing that attempt requires a native agent in the worker image.
				if attempt.Provider != "codex" || attempt.Model != "first-model" || !attempt.SelectionRecorded {
					t.Fatal("lost model selection", attempt)
				}
				return
			}
			waitWorkReview(t, s, project, draft.ID)
			var final shared.WorkItem
			decodeResponse(t, call("POST", "/v1/work-items", create, 200), &final)
			if final.ID != draft.ID || final.Kind != tc.kind || final.LatestAttemptID != attempt.ID || final.FileSpace != "worktree" || final.ControllerID != draft.ControllerID || final.ChatAccess != "owner" {
				t.Fatalf("create retry lost the reviewable worktree or its owner: %+v", final)
			}
			path := work + "/instruction?project_id=" + project + "&revision=first"
			var first struct{ Instruction string }
			decodeResponse(t, call("GET", path, "", 200), &first)
			if !strings.HasSuffix(first.Instruction, instruction) {
				t.Fatalf("unexpected first instruction: %q", first.Instruction)
			}
			checkStatus(t, humanRequest(t, s, bob, "GET", path, ""), 404)
		})
	}
}

// The selected worker is shared across profiles. The tasks keep their own
// checkouts and take turns on that worker.
func TestWorkspaceAgentLaunch(t *testing.T) {
	t.Parallel()
	const alice = "alice@example.com"
	s, _, project := capacityProject(t, alice)
	post := func(path, body string, status int, result any) {
		t.Helper()
		response := humanRequest(t, s, alice, "POST", "/v1/"+path, body)
		checkStatus(t, response, status)
		decodeResponse(t, response, result)
	}
	var worker, other shared.Workspace
	for i, target := range []*shared.Workspace{&worker, &other} {
		post("workspaces", fmt.Sprintf(`{"project_id":%q,"name":"Build worker %d","template_id":"development-v1","agent_kind":"codex","idempotency_key":"worker-%d"}`, project, i, i), 201, target)
	}
	var ids []string
	var group store.BuildSpace
	for i, kind := range []string{"software", "desktop", "data-science"} {
		var draft shared.WorkItem
		post("work-items", fmt.Sprintf(`{"project_id":%q,"workspace_id":%q,"kind":%q,"empty_thread":true,"presentation":"interactive-v1","idempotency_key":"task-%d"}`, project, worker.ID, kind, i), 201, &draft)
		if draft.WorkspaceID != worker.ID || draft.Kind != kind {
			t.Fatal("unexpected workspace agent", draft)
		}
		name := ""
		if i == 0 {
			name = `,"name":"Checkout"`
		}
		post("projects/"+project+"/build-spaces", fmt.Sprintf(`{"id":"checkout","work":%q%s}`, draft.ID, name), 200, &group)
		ids = append(ids, draft.ID)
		var attempt shared.WorkAttempt
		post("work-items/"+draft.ID+"/continue", fmt.Sprintf(`{"project_id":%q,"instruction":"Test checkout %d","presentation":"interactive-v1","expected_attempt_id":"","idempotency_key":"send-%d"}`, project, i, i), 202, &attempt)
		item := waitWorkReview(t, s, project, draft.ID)
		if attempt.WorkspaceID != worker.ID || item.WorkspaceID != worker.ID || item.FileSpace != "worktree" {
			t.Fatal("attempt changed targets", attempt, item)
		}
	}
	slices.Sort(ids)
	if group.Name != "Checkout" || !slices.Equal(group.WorkIDs, ids) {
		t.Fatal("workspace lost a thread", group)
	}
	var foreign shared.WorkItem
	post("work-items", fmt.Sprintf(`{"project_id":%q,"workspace_id":%q,"kind":"software","empty_thread":true,"idempotency_key":"foreign"}`, project, other.ID), 201, &foreign)
	var failure struct{ Code string }
	post("projects/"+project+"/build-spaces", fmt.Sprintf(`{"id":"checkout","work":%q}`, foreign.ID), 409, &failure)
	if failure.Code != "BUILD_SPACE_WORKER_CONFLICT" {
		t.Fatal("wrong conflict", failure)
	}
	post("projects/"+project+"/build-spaces", fmt.Sprintf(`{"id":"checkout","work":%q}`, ids[0]), 200, &group)
	if !slices.Equal(group.WorkIDs, ids) {
		t.Fatal("conflict changed workspace", group)
	}
	item, err := s.workRepository().Work(t.Context(), project, ids[0])
	if err != nil {
		t.Fatal(err)
	}
	failure.Code = ""
	post("work-items/"+item.ID+"/continue", fmt.Sprintf(`{"project_id":%q,"workspace_id":%q,"instruction":"Move","expected_attempt_id":%q,"idempotency_key":"move"}`, project, other.ID, item.LatestAttemptID), 409, &failure)
	if failure.Code != "BUILD_SPACE_WORKER_CONFLICT" {
		t.Fatal("grouped thread could move to another worker", failure)
	}
}

package api

import (
	"agent-workbench/internal/shared"
	"encoding/json"
	"strings"
	"testing"
)

func TestWorkDraftOwnershipIdempotencyAndCancellation(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	a, b := domainProject(t, s, "work-a"), domainProject(t, s, "work-b")
	s.cfg.ProjectTokens = map[string]string{"a": a.ID, "b": b.ID}
	ws := domainWorkspace(t, s, "a", a.ID, "workspace")
	body := `{"project_id":"` + a.ID + `","workspace_id":"` + ws.ID + `","specification_path":"specs/task.json","specification_digest":"` + strings.Repeat("a", 64) + `","kind":"software","idempotency_key":"work"}`
	response := domainRequest(t, s, "a", "POST", "/v1/work-items", body)
	checkStatus(t, response, 201)
	var item shared.WorkItem
	if err := json.Unmarshal(response.Body.Bytes(), &item); err != nil {
		t.Fatal(err)
	}
	if item.State != "draft" {
		t.Fatal("unverified work accepted for execution")
	}
	if got := domainRequest(t, s, "a", "POST", "/v1/work-items", body); got.Code != 200 {
		t.Fatal(got.Code, got.Body.String())
	}
	if got := domainRequest(t, s, "a", "POST", "/v1/work-items", strings.Replace(body, "task.json", "changed.json", 1)); got.Code != 409 {
		t.Fatal("conflicting retry", got.Code)
	}
	if got := domainRequest(t, s, "a", "POST", "/v1/work-items", strings.Replace(body, "specs/task.json", "../task.json", 1)); got.Code != 400 {
		t.Fatal("traversal", got.Code)
	}
	for _, path := range []string{"/v1/work-items?project_id=" + a.ID, "/v1/work-items/" + item.ID + "?project_id=" + a.ID} {
		if got := domainRequest(t, s, "b", "GET", path, ""); got.Code != 404 {
			t.Fatal("foreign read", got.Code)
		}
	}
	if got := domainRequest(t, s, "b", "GET", "/v1/work-items/"+item.ID, ""); got.Code != 404 {
		t.Fatal("foreign item", got.Code)
	}
	if got := domainRequest(t, s, "b", "POST", "/v1/work-items/"+item.ID+"/cancel", `{"project_id":"`+b.ID+`"}`); got.Code != 404 {
		t.Fatal("foreign cancellation", got.Code)
	}
	for i := 0; i < 2; i++ {
		got := domainRequest(t, s, "a", "POST", "/v1/work-items/"+item.ID+"/cancel", `{"project_id":"`+a.ID+`"}`)
		if got.Code != 200 || !strings.Contains(got.Body.String(), `"state":"cancelled"`) {
			t.Fatal(got.Code, got.Body.String())
		}
	}
}

func TestWorkExecutionRoutesProjectFencing(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	a, b := domainProject(t, s, "execution-a"), domainProject(t, s, "execution-b")
	s.cfg.ProjectTokens = map[string]string{"a": a.ID, "b": b.ID}
	ws := domainWorkspace(t, s, "a", a.ID, "workspace")
	body := `{"project_id":"` + a.ID + `","workspace_id":"` + ws.ID + `","specification_path":"work.json","specification_digest":"` + strings.Repeat("a", 64) + `","kind":"research","idempotency_key":"create"}`
	response := domainRequest(t, s, "a", "POST", "/v1/work-items", body)
	checkStatus(t, response, 201)
	var item shared.WorkItem
	decodeResponse(t, response, &item)
	runBody := `{"project_id":"` + a.ID + `","idempotency_key":"run"}`
	var attempt shared.WorkAttempt
	for i := 0; i < 2; i++ {
		response = domainRequest(t, s, "a", "POST", "/v1/work-items/"+item.ID+"/run", runBody)
		checkStatus(t, response, 202)
		var got shared.WorkAttempt
		decodeResponse(t, response, &got)
		if i > 0 && got.ID != attempt.ID {
			t.Fatal("duplicate execution")
		}
		attempt = got
	}
	response = domainRequest(t, s, "a", "GET", "/v1/work-items/"+item.ID+"/attempts", "")
	if response.Code != 200 || !strings.Contains(response.Body.String(), attempt.ID) {
		t.Fatal(response.Code, response.Body.String())
	}
	for _, suffix := range []string{"/attempts", "/artifacts/private/content"} {
		response = domainRequest(t, s, "b", "GET", "/v1/work-items/"+item.ID+suffix, "")
		checkStatus(t, response, 404)
	}
	response = domainRequest(t, s, "a", "POST", "/v1/work-items/"+item.ID+"/review", `{"project_id":"`+a.ID+`","accepted":true}`)
	checkStatus(t, response, 409)
	response = domainRequest(t, s, "a", "POST", "/v1/work-items/"+item.ID+"/cancel", `{"project_id":"`+a.ID+`"}`)
	if response.Code != 200 || !strings.Contains(response.Body.String(), `"state":"running"`) {
		t.Fatal(response.Code, response.Body.String())
	}
}

func TestArchiveThread(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	a, b := domainProject(t, s, "archive-a"), domainProject(t, s, "archive-b")
	s.cfg.ProjectTokens = map[string]string{"a": a.ID, "b": b.ID}
	ws := domainWorkspace(t, s, "a", a.ID, "workspace")
	response := domainRequest(t, s, "a", "POST", "/v1/work-items", `{"project_id":"`+a.ID+`","workspace_id":"`+ws.ID+`","empty_thread":true,"kind":"software","idempotency_key":"thread"}`)
	var item shared.WorkItem
	if response.Code != 201 || json.Unmarshal(response.Body.Bytes(), &item) != nil {
		t.Fatal(response.Code, response.Body.String())
	}
	path := "/v1/work-items/" + item.ID + "/archive"
	if got := domainRequest(t, s, "b", "POST", path, `{"project_id":"`+b.ID+`","archived":true}`); got.Code != 404 {
		t.Fatal(got.Code, got.Body.String())
	}
	if got := domainRequest(t, s, "a", "POST", path, `{"project_id":"`+a.ID+`"}`); got.Code != 400 {
		t.Fatal(got.Code, got.Body.String())
	}
	for _, archived := range []bool{true, true, false, false} {
		body, _ := json.Marshal(map[string]any{"project_id": a.ID, "archived": archived})
		got := domainRequest(t, s, "a", "POST", path, string(body))
		checkStatus(t, got, 200)
		list := domainRequest(t, s, "a", "GET", "/v1/work-items?project_id="+a.ID, "")
		var result struct {
			Items []shared.WorkItem `json:"items"`
		}
		if list.Code != 200 || json.Unmarshal(list.Body.Bytes(), &result) != nil || len(result.Items) != 1 {
			t.Fatal(list.Code, list.Body.String())
		}
		stored := result.Items[0]
		if stored.Archived != archived || stored.State != "draft" || stored.ID != item.ID || stored.WorkspaceID != ws.ID {
			t.Fatalf("unexpected item: %+v", stored)
		}
	}
}

func TestChangeWorkspaceProfile(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	a, b := domainProject(t, s, "profile-a"), domainProject(t, s, "profile-b")
	s.cfg.ProjectTokens = map[string]string{"a": a.ID, "b": b.ID}
	ws := domainWorkspace(t, s, "a", a.ID, "workspace")
	response := domainRequest(t, s, "a", "POST", "/v1/work-items", `{"project_id":"`+a.ID+`","workspace_id":"`+ws.ID+`","empty_thread":true,"kind":"software","idempotency_key":"thread"}`)
	var item shared.WorkItem
	if response.Code != 201 || json.Unmarshal(response.Body.Bytes(), &item) != nil {
		t.Fatal(response.Code, response.Body.String())
	}
	path := "/v1/work-items/" + item.ID + "/profile"
	change := func(token, project, from, to, attempt string, want int) {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"project_id": project, "expected_profile": from, "profile": to, "expected_attempt_id": attempt})
		got := domainRequest(t, s, token, "POST", path, string(body))
		checkStatus(t, got, want)
		if want != 200 {
			return
		}
		saved, err := s.workRepository().Work(t.Context(), a.ID, item.ID)
		if err != nil || saved.WorkspaceProfile() != to || saved.Kind != "software" || saved.WorkspaceID != ws.ID || saved.LatestAttemptID != "" || saved.State != "draft" || (to == saved.Kind && saved.Profile != "") {
			t.Fatalf("unexpected task after switching: %+v %v", saved, err)
		}
	}
	change("b", b.ID, "software", "desktop", "", 404)
	change("a", a.ID, "software", "digest", "", 400)
	change("a", a.ID, "software", "desktop", "older", 409)
	change("a", a.ID, "software", "data-science", "", 200)
	change("a", a.ID, "software", "data-science", "", 200)
	change("a", a.ID, "software", "desktop", "", 409)
	change("a", a.ID, "data-science", "desktop", "", 200)
	change("a", a.ID, "desktop", "software", "", 200)
	repo := s.workRepository()
	stored, err := repo.Work(t.Context(), a.ID, item.ID)
	if err != nil {
		t.Fatal(err)
	}
	active := stored
	active.State = "running"
	if err := repo.ReplaceWork(t.Context(), stored, active); err != nil {
		t.Fatal(err)
	}
	change("a", a.ID, "software", "desktop", "", 409)
}

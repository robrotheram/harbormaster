package api

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func TestDesignRoomRevisionAndApproval(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	var calls int
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		answer := `{"proposal":"We can queue retries.","follow_up":"Which failures are retryable?","brief":"Queue retryable failures.","diagram":{"title":"Retry flow","nodes":[{"id":"worker","kind":"service","label":"Worker"},{"id":"queue","kind":"store","label":"Retry queue"}],"flows":[{"from":"worker","to":"queue","label":"Retry event"}]}}`
		if calls > 0 {
			if !strings.Contains(string(body), "Which failures are retryable?") || !strings.Contains(string(body), "Manually labelled queue") {
				t.Error("follow-up lost conversation or architecture")
			}
			answer = `{"proposal":"Retry network failures.","brief":"Queue only network failures.","follow_up":"What is the retry limit?"}`
		}
		calls++
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, answer)
	}))
	defer upstream.Close()
	rt.upstream = upstream.URL

	const path = "/v1/projects/default/design-room"
	const scene = `{"revision":0,"elements":[{"id":"choice","type":"text","text":"Keep the checkpoint","version":1,"x":0,"y":0,"width":200,"height":30},{"id":"other","type":"text","text":"Discarded alternative","version":1,"x":0,"y":100,"width":200,"height":30}]}`
	s.cfg.ProjectTokens = map[string]string{"agent": "default"}
	if w := domainRequest(t, s, "agent", "POST", path, scene); w.Code != 404 {
		t.Fatal("agent wrote shared design", w.Code)
	}
	if w := request(t, s, "POST", path, scene); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if w := request(t, s, "POST", path, scene); w.Code != 409 {
		t.Fatal("stale edit", w.Code)
	}
	if w := request(t, s, "GET", path+"?after=1", ""); w.Code != 200 || strings.Contains(w.Body.String(), "checkpoint") {
		t.Fatal("unchanged poll", w.Code, w.Body.String())
	}
	ws := create(t, s, "design-worker")
	if _, err := rt.StartConfigured(t.Context(), ws.ID, protocol.WorkspaceSpec{}); err != nil {
		t.Fatal(err)
	}
	ask := fmt.Sprintf(`{"revision":1,"workspace_id":%q,"selected":["choice"],"question":"How should we handle retries?"}`, ws.ID)
	if w := request(t, s, "POST", path+"/ask", ask); w.Code != 200 || !strings.Contains(w.Body.String(), `"diagram_updated":true`) {
		t.Fatal(w.Code, w.Body.String())
	}
	wApplied := request(t, s, "GET", path, "")
	var applied store.DesignRoom
	if json.Unmarshal(wApplied.Body.Bytes(), &applied) != nil || applied.Architecture != nil || len(applied.Turns) != 1 || applied.Turns[0].Board.Status != "applied" || !strings.Contains(string(applied.Elements), "Retry queue") {
		t.Fatal("worker edit must be visible before any editor opens", wApplied.Body.String())
	}
	edited := strings.Replace(string(applied.Elements), "Keep the checkpoint", "Manually labelled queue", 1)
	editScene := fmt.Sprintf(`{"revision":2,"elements":%s}`, edited)
	if w := request(t, s, "POST", path, editScene); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	follow := strings.Replace(strings.Replace(ask, `"revision":1`, `"revision":3`, 1), "How should we handle retries?", "Only network failures.", 1)
	if w := request(t, s, "POST", path+"/ask", follow); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if w := request(t, s, "POST", path+"/ask", follow); w.Code != 409 || calls != 2 {
		t.Fatal("stale turn repeated inference", w.Code, calls)
	}
	if w := request(t, s, "GET", path+"/discussion?before=3", ""); w.Code != 200 || !strings.Contains(w.Body.String(), "Which failures are retryable?") || strings.Contains(w.Body.String(), "Only network failures.") {
		t.Fatal(w.Body.String())
	}

	if w := request(t, s, "GET", "/v1/work-items?project_id=default", ""); strings.Contains(w.Body.String(), "work_") {
		t.Fatal("question unexpectedly created work", w.Body.String())
	}
	if w := humanRequest(t, s, "outsider@example.com", "GET", path, ""); w.Code != 404 {
		t.Fatal("foreign member read room", w.Code)
	}
	action := fmt.Sprintf(`{"revision":4,"workspace_id":%q,"selected":["choice"]}`, ws.ID)
	if w := request(t, s, "POST", path+"/approve", strings.Replace(action, `"revision":4`, `"revision":0`, 1)); w.Code != 409 {
		t.Fatal("stale approval", w.Code)
	}
	var attempt shared.WorkAttempt
	for i := 0; i < 2; i++ {
		w := request(t, s, "POST", path+"/approve", action)
		var got shared.WorkAttempt
		if w.Code != 202 || json.Unmarshal(w.Body.Bytes(), &got) != nil || got.ID == "" {
			t.Fatalf("approve %d: %d %s", i, w.Code, w.Body)
		}
		if i > 0 && attempt.ID != got.ID {
			t.Fatal("duplicate dispatch")
		}
		attempt = got
	}
	w := request(t, s, "GET", path, "")
	var room store.DesignRoom
	if json.Unmarshal(w.Body.Bytes(), &room) != nil || room.WorkID != attempt.WorkItemID || room.ApprovedRevision != 4 || len(room.Turns) != 2 || room.Turns[0].Board.Status != "applied" || room.Turns[1].Board.Status != "discussion" || room.Architecture != nil {
		t.Fatal(w.Body.String())
	}
	w = request(t, s, "GET", "/v1/work-items/"+room.WorkID+"/instruction?project_id=default", "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), "Queue only network failures.") || strings.Contains(w.Body.String(), "Retry queue") || !strings.Contains(w.Body.String(), "Manually labelled queue") || strings.Contains(w.Body.String(), "Discarded alternative") {
		t.Fatal(w.Code, w.Body.String())
	}
	edit := fmt.Sprintf(`{"revision":4,"workspace_id":%q,"question":"Draw the retry limit.","edit_board":true}`, ws.ID)
	if w := request(t, s, "POST", path+"/ask", edit); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	w = request(t, s, "GET", path, "")
	if json.Unmarshal(w.Body.Bytes(), &room) != nil || len(room.Turns) != 3 || room.Turns[2].Board.Status != "unchanged" || room.Architecture != nil {
		t.Fatal("explicit drawing request returned only discussion", w.Body.String())
	}

}

func TestPlanReportSharesRevisionWithBoard(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	const path = "/v1/projects/default/design-room"
	save := func(base int, markdown string) int {
		t.Helper()
		b, _ := json.Marshal(map[string]any{"base_revision": base, "markdown": markdown})
		return request(t, s, "POST", path+"/report", string(b)).Code
	}
	if got := save(0, "# First plan"); got != 200 {
		t.Fatal(got)
	}
	if got := save(0, "lost update"); got != 409 {
		t.Fatal(got)
	}
	if w := request(t, s, "POST", path, `{"revision":1,"elements":[{"id":"shape","type":"rectangle","x":0,"y":0,"width":10,"height":10,"version":1}]}`); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if got := save(1, "# Reviewed plan"); got != 200 {
		t.Fatal(got)
	}
	if got := save(2, strings.Repeat("x", 24001)); got != 400 {
		t.Fatal(got)
	}
	var room store.DesignRoom
	if err := json.Unmarshal(request(t, s, "GET", path, "").Body.Bytes(), &room); err != nil || room.Revision != 3 || room.ReportRevision != 2 || room.Report != "# Reviewed plan" || !strings.Contains(string(room.Elements), "shape") {
		t.Fatal(room, err)
	}
	ws := create(t, s, "report-worker")
	input := fmt.Sprintf(`{"revision":3,"workspace_id":%q}`, ws.ID)
	w := request(t, s, "POST", path+"/approve", input)
	var attempt shared.WorkAttempt
	if w.Code != 202 || json.Unmarshal(w.Body.Bytes(), &attempt) != nil {
		t.Fatal(w.Code, w.Body.String())
	}
	if got := save(2, "Amended later"); got != 200 {
		t.Fatal(got)
	}
	w = request(t, s, "GET", "/v1/work-items/"+attempt.WorkItemID+"/instruction?project_id=default", "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), "Reviewed plan") || strings.Contains(w.Body.String(), "Amended later") {
		t.Fatal(w.Code, w.Body.String())
	}
}

func TestDesignRoomRecreatesDeletedComponents(t *testing.T) {
	t.Parallel()
	scene := json.RawMessage(`[{"id":"loans","type":"rectangle","version":1},{"id":"sender","type":"rectangle","version":2,"isDeleted":true},{"id":"notify","type":"arrow","version":2,"isDeleted":true}]`)
	edit := shared.DesignDiagram{Nodes: []shared.DesignNode{{ID: "sender", Label: "Email sender", Kind: "service"}},
		Flows: []shared.DesignFlow{{ID: "notify", From: "loans", To: "sender", Label: "Return confirmed"}}}
	if !prepareBoardEdit(&edit, scene) || edit.Nodes[0].ID == "sender" || edit.Flows[0].To != edit.Nodes[0].ID || edit.Flows[0].ID == "notify" || edit.BoardVersions["loans"] != 1 {
		t.Fatal("re-added component and its arrow must have usable identities", edit)
	}
}

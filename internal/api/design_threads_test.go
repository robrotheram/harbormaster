package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
)

func TestDesignAssistantFollowsSelectedThread(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	const path = "/v1/projects/default/design-room"
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct{ Messages []struct{ Content string } }
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || len(payload.Messages) != 2 {
			t.Error("missing messages")
			return
		}
		var prompt struct {
			History  []shared.DesignExchange `json:"prior_discussion"`
			Question string                  `json:"latest_message"`
			Scene    string                  `json:"shared_design"`
		}
		if err := json.Unmarshal([]byte(payload.Messages[1].Content), &prompt); err != nil {
			t.Error(err)
			return
		}
		switch prompt.Question {
		case "New idea":
			if len(prompt.History) != 0 || strings.Contains(prompt.Scene, "Prior decision") {
				t.Error("new thread inherited main context", prompt)
			}
		case "Alternative":
			if len(prompt.History) != 1 || prompt.History[0].Question != "First idea" || strings.Contains(prompt.Scene, "Prior decision") {
				t.Error("wrong fork history", prompt)
			}
		case "Review our decision":
			if len(prompt.History) != 2 || !strings.Contains(prompt.Scene, "Prior decision") || strings.Contains(payload.Messages[1].Content, "private to Alice") {
				t.Error("another user's generation entered the prompt", prompt)
			}
		}
		reply, _ := json.Marshal(shared.DesignReply{Proposal: prompt.Question, Brief: prompt.Question})
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, reply)
	}))
	defer gateway.Close()
	rt.upstream = gateway.URL
	ws := create(t, s, "design-thread")
	if _, err := rt.StartConfigured(t.Context(), ws.ID, protocol.WorkspaceSpec{}); err != nil {
		t.Fatal(err)
	}
	post := func(action, body string) {
		t.Helper()
		w := request(t, s, "POST", path+action, body)
		checkStatus(t, w, 200)
	}
	ask := func(rev int, thread, msg string) {
		t.Helper()
		post("/ask", fmt.Sprintf(`{"revision":%d,"workspace_id":%q,"thread_id":%q,"question":%q}`, rev, ws.ID, thread, msg))
	}
	ask(0, "", "First idea")
	ask(1, "", "Prior decision")
	post("/threads", `{"id":"branch","title":"Alternative","fork_revision":1}`)
	post("/threads", `{"id":"fresh","title":"Fresh idea"}`)
	ask(4, "branch", "Alternative")
	ask(5, "fresh", "New idea")
	checkStatus(t, request(t, s, "GET", path+"?thread=missing", ""), 404)
	if w := humanRequest(t, s, "outsider@example.com", "POST", path+"/threads", `{"id":"other","title":"Other"}`); w.Code != 404 {
		t.Fatal("nonmember created a thread", w.Code)
	}
	const statePath = path + "/thread-state"
	for _, body := range []string{
		`{"state":"deleted","revision":6}`, `{"id":"branch","state":"deleted"}`,
		`{"id":"branch","state":"unknown","revision":6}`,
	} {
		checkStatus(t, request(t, s, "POST", statePath, body), 400)
	}
	if w := humanRequest(t, s, "outsider@example.com", "POST", statePath, `{"id":"branch","state":"deleted","revision":6}`); w.Code != 404 {
		t.Fatal("nonmember changed thread state", w.Code)
	}
	post("/thread-state", `{"id":"branch","state":"archived","revision":6}`)
	checkStatus(t, request(t, s, "POST", statePath, `{"id":"branch","state":"deleted","revision":6}`), 409)
	post("/thread-state", `{"id":"branch","state":"active","revision":7}`)
	post("/thread-state", `{"id":"branch","state":"deleted","revision":8}`)
	checkStatus(t, request(t, s, "GET", path+"?thread=branch", ""), 404)
	main, err := s.Store.ResolveDesignThread(t.Context(), "default", "alice", "", false)
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.Store.SaveDesignViewTurn(t.Context(), "default", 9, "alice", "private to Alice", shared.DesignReply{Brief: "private to Alice"}, false, "", nil, main)
	if err != nil {
		t.Fatal(err)
	}
	ask(10, "", "Review our decision")
}

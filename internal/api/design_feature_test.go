package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"agent-workbench/internal/runtime/protocol"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func TestFeatureConversationPrivacy(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	const root = "/v1/projects/default"
	const room = root + "/design-room"
	const member = "alice@example.com"
	checkStatus(t, request(t, s, "POST", root+"/members", `{"email":"alice@example.com","role":"member","revision":0,"action":"invite"}`), 200)
	checkStatus(t, humanRequest(t, s, member, "POST", root+"/accept-invitation", `{"revision":1}`), 200)
	f := doJSON[store.Feature](t, s, "POST", root+"/features", `{"action":"create","idempotency_key":"guest","brief":{"title":"Guest checkout","risk":"local","example":"Order without an account","services":[],"test_services":[],"contracts":[]}}`, 201)
	open := fmt.Sprintf(`{"id":"personal","feature_id":%q}`, f.ID)
	checkStatus(t, humanRequest(t, s, "outside@example.com", "POST", room+"/threads", open), 404)
	s.cfg.ProjectTokens = map[string]string{"automation": "default"}
	checkStatus(t, domainRequest(t, s, "automation", "POST", room+"/threads", open), 404)
	for _, invalid := range []string{
		`{"id":"x","feature_id":"../other"}`,
		`{"id":"x","feature_id":"feature","fork_revision":1}`,
		`{"id":"x","feature_id":"feature","parent_id":"branch","fork_revision":1}`,
		`{"id":"x","feature_id":"feature","archived":true}`,
		`{"id":"x","feature_id":"feature","title":"Overwrite"}`,
	} {
		checkStatus(t, request(t, s, "POST", room+"/threads", invalid), 400)
	}
	checkStatus(t, request(t, s, "POST", room+"/threads", `{"id":"x","feature_id":"missing"}`), 409)
	checkStatus(t, humanRequest(t, s, member, "POST", room+"/threads", open), 200)
	checkStatus(t, humanRequest(t, s, member, "POST", room+"/discussion", `{"thread_id":"personal","message":"private analysis"}`), 200)
	checkStatus(t, request(t, s, "GET", room+"?thread=personal", ""), 404)
	checkStatus(t, request(t, s, "POST", room+"/threads", open), 409)
	mine := doJSON[store.DesignThread](t, s, "POST", room+"/threads", fmt.Sprintf(`{"id":"mine","feature_id":%q}`, f.ID), 200)
	retry := doJSON[store.DesignThread](t, s, "POST", room+"/threads", fmt.Sprintf(`{"id":"retry","feature_id":%q}`, f.ID), 200)
	if mine.ID != "mine" || mine.Title != f.Title || mine.FeatureID != f.ID || mine != retry {
		t.Fatal(mine, retry)
	}
	type result struct {
		Threads  []store.DesignThreadItem `json:"threads"`
		Revision int                      `json:"revision"`
		Turns    []shared.DesignExchange  `json:"turns"`
	}
	thread := doJSON[result](t, s, "GET", room+"?thread=mine", "", 200)
	if thread.Revision != 3 || len(thread.Turns) != 0 || len(thread.Threads) != 1 || thread.Threads[0].DesignThread != mine {
		t.Fatal("other member visible in a personal conversation", thread)
	}
	index := doJSON[store.DesignThreadIndex](t, s, "GET", room+"/threads", "", 200)
	if len(index.Items) != 2 || index.Items[1].DesignThread != mine {
		t.Fatal(index)
	}
	audit := doJSON[result](t, s, "GET", room+"?thread=personal&audit=1", "", 200)
	if len(audit.Turns) != 1 || audit.Turns[0].Question != "private analysis" || len(audit.Threads) != 2 || audit.Threads[0].FeatureID != f.ID {
		t.Fatal("explicit audit missing", audit)
	}
	if rt.starts != 0 {
		t.Fatal("opening a feature conversation started a worker")
	}
}

func TestFeatureConversationPrompt(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	ctx := t.Context()
	const path = "/v1/projects/default/design-room"
	f := store.Feature{ID: "feature_checkout", ProjectID: "default", Stage: "building", Brief: 1, FeatureBrief: store.FeatureBrief{
		Title: "Guest checkout", Example: "Orders work without accounts", Risk: "shared", Reviewer: "excluded-tester",
		Services: []string{"Orders"}, TestServices: []string{"Identity"}, Contracts: []string{"Checkout.v1"},
	}, History: []store.FeatureEvent{{Action: "accept", Note: "excluded acceptance note"}}}
	task := shared.BoardCreate{ProjectID: f.ProjectID, Kind: "software", Title: "Implement payment", Description: "excluded instructions", IdempotencyKey: "task"}
	if err := s.Store.SaveFeature(ctx, &f, &task, "excluded-controller"); err != nil {
		t.Fatal(err)
	}
	checkStatus(t, request(t, s, "POST", path+"/threads", `{"id":"mine","feature_id":"feature_checkout"}`), 200)
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct{ Messages []struct{ Content string } }
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || len(payload.Messages) != 2 {
			t.Error("missing messages")
			return
		}
		var prompt struct {
			Question string `json:"latest_message"`
			Scene    string `json:"shared_design"`
		}
		if err := json.Unmarshal([]byte(payload.Messages[1].Content), &prompt); err != nil {
			t.Error(err)
			return
		}
		if strings.Contains(payload.Messages[1].Content, "excluded") {
			t.Error("non-public data or unneeded records forwarded to inference", prompt)
		}
		if prompt.Question == "Independent" {
			if strings.Contains(prompt.Scene, "Guest checkout") || strings.Contains(prompt.Scene, "Implement payment") {
				t.Error("unlinked conversation received live feature context", prompt)
			}
		} else {
			want := []string{"Guest checkout", "Implement payment", "Checkout.v1", "Identity", "feature owner=true, tester=false"}
			switch prompt.Question {
			case "Initial":
				want = append(want, "Orders work without accounts", "planned", "you control=false, reviewer=open")
			case "Restarted":
				want = append(want, "ready to start", "Candidate freshness at last check: stale")
			default:
				want = append(want, "Refund only once", "awaiting_review", "you control=false, reviewer=other", "Candidate freshness at last check: conflict")
			}
			for _, text := range want {
				if !strings.Contains(prompt.Scene, text) {
					t.Errorf("missing %q in %q", text, prompt.Scene)
				}
			}
		}
		source := "flowchart LR\n  A --> B"
		reply := shared.DesignReply{Proposal: "Discuss next actions", Brief: "Working notes"}
		if prompt.Question != "Independent" {
			reply.Source = &source
		}
		data, _ := json.Marshal(reply)
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, data)
	}))
	defer gateway.Close()
	rt.upstream = gateway.URL
	ws := create(t, s, "feature-assistant")
	if _, err := rt.StartConfigured(ctx, ws.ID, protocol.WorkspaceSpec{}); err != nil {
		t.Fatal(err)
	}
	ask := func(revision int, thread, message string, edit bool) {
		t.Helper()
		body := fmt.Sprintf(`{"workspace_id":%q,"revision":%d,"thread_id":%q,"question":%q,"board_format":"mermaid","edit_board":%t}`, ws.ID, revision, thread, message, edit)
		answer := doJSON[struct {
			Updated bool `json:"diagram_updated"`
		}](t, s, "POST", path+"/ask", body, 200)
		if answer.Updated != edit {
			t.Fatal("board edit did not follow the user's explicit action", message, answer)
		}
	}
	ask(1, "mine", "Initial", false)
	f.Brief++
	f.Example = "Refund only once"
	f.Stage = "testing"
	f.Snapshot = &store.FeatureSnapshot{Number: 1, Brief: f.Brief, Attempts: map[string]string{f.WorkIDs[0]: "excluded-attempt"}}
	if err := s.Store.SaveFeature(ctx, &f, nil, ""); err != nil {
		t.Fatal(err)
	}
	repo := s.workRepository()
	old, err := repo.Work(ctx, f.ProjectID, f.WorkIDs[0])
	if err != nil {
		t.Fatal(err)
	}
	next := old
	next.State, next.LatestAttemptID = "awaiting_review", "excluded-attempt"
	next.ReviewerID = "excluded-tester"
	next.SpecificationPath = "excluded-secret-path"
	next.ArtifactPaths = []string{"excluded-artifact"}
	if err := repo.ReplaceWork(ctx, old, next); err != nil {
		t.Fatal(err)
	}
	// Reuse a recent display hint without leaking any paths or starting a check.
	s.featureChecks.checks = map[featureCheckKey]*featureCheck{
		{f.ProjectID, f.ID, f.Revision}: {
			expires: time.Now().Add(30 * time.Second),
			status:  candidateStatus{Freshness: "conflict", Conflicts: []string{"excluded-conflict-path"}},
		},
	}
	ask(2, "mine", "Update", false)
	ask(3, "", "Independent", false)
	ask(4, "mine", "Draw", true)
	restarted := next
	restarted.State, restarted.LatestAttemptID = "in_progress", "excluded-new-attempt"
	if err := repo.ReplaceWork(ctx, next, restarted); err != nil {
		t.Fatal(err)
	}
	ask(5, "mine", "Restarted", false)
}

func TestFeatureDiscussionUsesOnlyCompletedFreshnessHints(t *testing.T) {
	t.Parallel()
	f := store.Feature{ProjectID: "shop", ID: "guest", Revision: 4, Stage: "testing", Brief: 2, Snapshot: &store.FeatureSnapshot{Brief: 2}, WorkIDs: []string{"orders"}}
	tasks := []store.FeatureTaskStatus{{State: "awaiting_review"}}
	var cache featureCheckCache
	assertFreshness := func(want string) {
		t.Helper()
		if got := cache.knownFreshness(f, tasks); got != want {
			t.Errorf("got %q, want %q", got, want)
		}
	}
	assertFreshness("unknown")
	entry := &featureCheck{done: make(chan struct{})}
	cache.checks = map[featureCheckKey]*featureCheck{{f.ProjectID, f.ID, f.Revision}: entry}
	assertFreshness("unknown")
	close(entry.done)
	entry.expires = time.Now().Add(30 * time.Second)
	assertFreshness("current")
	f.Revision++
	assertFreshness("unknown")
	f.Revision--
	entry.expires = time.Now().Add(-time.Second)
	assertFreshness("unknown")
	tasks[0].CandidateChanged = true
	assertFreshness("stale")
	f.Stage = "building"
	assertFreshness("")
}

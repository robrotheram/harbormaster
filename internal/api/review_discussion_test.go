package api

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func TestReviewDiscussion(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	p := domainProject(t, s, "review-notes")
	member := "reviewer@example.com"
	path := "/v1/projects/" + p.ID
	checkStatus(t, request(t, s, "POST", path+"/members", `{"email":"reviewer@example.com","role":"member","revision":0,"action":"invite"}`), 200)
	checkStatus(t, humanRequest(t, s, member, "POST", path+"/accept-invitation", `{"revision":1}`), 200)
	repo := orchestration.Repository{DB: s.Store.DB}
	item, _, err := repo.CreateWork(t.Context(), shared.WorkItem{ProjectID: p.ID, WorkspaceID: "ws_review", Kind: "software", FileSpace: "worktree", LatestAttemptID: "attempt_first"}, "file-notes")
	if err != nil {
		t.Fatal(err)
	}
	endpoint := path + "/checkouts/" + item.ID + "/discussion"
	comment := fmt.Sprintf(`{"action":"comment","attempt":"attempt_first","version":"%s","path":"src/main.rs","line":{"side":"after","start":3,"end":6},"text":"Check the error case."}`, strings.Repeat("a", 64))
	checkStatus(t, humanRequest(t, s, "outsider@example.com", "GET", endpoint, ""), 404)
	checkStatus(t, humanRequest(t, s, "outsider@example.com", "POST", endpoint, comment), 404)
	other := domainProject(t, s, "other-review")
	checkStatus(t, request(t, s, "GET", strings.Replace(endpoint, p.ID, other.ID, 1), ""), 404)
	checkStatus(t, request(t, s, "POST", endpoint, strings.Replace(comment, "src/main.rs", "../main.rs", 1)), 400)
	checkStatus(t, request(t, s, "POST", endpoint, strings.Replace(comment, `"end":6`, `"end":2`, 1)), 400)
	checkStatus(t, request(t, s, "POST", endpoint, strings.Replace(comment, "attempt_first", "old", 1)), 409)
	res := humanRequest(t, s, member, "POST", endpoint, comment)
	checkStatus(t, res, 200)
	var list struct {
		Items []store.ReviewThread `json:"items"`
	}
	if err := json.Unmarshal(res.Body.Bytes(), &list); err != nil || len(list.Items) != 1 {
		t.Fatal(err, res.Body)
	}
	root := list.Items[0]
	if root.Line.Start != 3 || root.Messages[0].Author == "" || root.Messages[0].Author == "operator" {
		t.Fatal(root)
	}
	send := func(action, text string) {
		body := fmt.Sprintf(`{"action":"%s","thread":"%s","text":%q}`, action, root.ID, text)
		checkStatus(t, request(t, s, "POST", endpoint, body), 200)
	}
	send("reply", "Handled.")
	send("resolve", "")
	s = New(s.Store, rt, s.cfg)
	res = humanRequest(t, s, member, "GET", endpoint, "")
	if err := json.Unmarshal(res.Body.Bytes(), &list); err != nil || len(list.Items) != 1 || len(list.Items[0].Messages) != 2 || list.Items[0].ResolvedBy != "operator" {
		t.Fatal(err, res.Body)
	}
	send("reopen", "")
	if ok, err := s.Store.SaveReviewDiscussion(t.Context(), p.ID, item.ID, 1, nil); err != nil || ok {
		t.Fatal("accepted stale update", err)
	}
	ingress := dashboardIngress(t, s)
	for _, method := range []string{"POST", "GET"} {
		body := ""
		if method == "POST" {
			body = `{"action":"comment","attempt":"attempt_first","text":"General feedback"}`
		}
		r := httptest.NewRequest(method, "http://localhost/ui-api"+strings.TrimPrefix(endpoint, "/v1"), strings.NewReader(body))
		r.Header.Set("Origin", "http://localhost")
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Workbench-Request", "1")
		w := httptest.NewRecorder()
		ingress.ServeHTTP(w, r)
		checkStatus(t, w, 200)
		list.Items = nil
		if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil || len(list.Items) != 2 || list.Items[0].ResolvedBy != "" || list.Items[1].Messages[0].Text != "General feedback" {
			t.Fatal(method, err, w.Body)
		}
	}
	if rt.starts != 0 {
		t.Fatal("review started a worker")
	}
}

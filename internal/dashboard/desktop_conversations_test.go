package dashboard

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"agent-workbench/internal/shared"
)

func TestDesktopConversationGrant(t *testing.T) {
	type post struct {
		Path string
		Body json.RawMessage
	}
	var fixture struct {
		Origin        string
		Conversations struct {
			Reads                               []string
			Create, First, Send, Archive, Start post
		}
	}
	data, err := os.ReadFile("testdata/desktop-auth.json")
	if err != nil || json.Unmarshal(data, &fixture) != nil {
		t.Fatal("contract", err)
	}
	origin := fixture.Origin
	d := newDesktopAuth(origin, strings.TrimPrefix(origin, "https://"), "test")
	user := dashboardUser{ID: "user", Email: "user@example.test"}
	key := strings.Repeat("k", 32)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h, err := shared.VerifyHumanAccess(key, strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "), time.Now())
		if err != nil || h.ID != shared.SubscriptionIdentity("test", user.ID) || r.Header.Get("Cookie") != "" || r.Header.Get("X-Auth-Request-User") != "" {
			t.Error("unverified or forwarded identity")
		}
		if r.Method == "POST" && r.Header.Get("Content-Type") != "application/json" {
			t.Error("missing JSON header")
		}
		shared.JSON(w, 200, map[string]string{"route": r.URL.RequestURI()})
	}))
	defer upstream.Close()
	handler, err := NewHostedInteractiveHandler(upstream.URL, upstream.URL, strings.Repeat("r", 32), key)
	if err != nil {
		t.Fatal(err)
	}

	device, code := d.start()
	decision := fmt.Sprintf(`{"user_code":%q,"user_id":"user","decision":"connect","remember":true}`, code)
	w := httptest.NewRecorder()
	d.browser(w, httptest.NewRequest("POST", origin+desktopPath, strings.NewReader(decision)), user)
	if w.Code != 204 {
		t.Fatal(w.Code)
	}
	token := ""
	body := fmt.Sprintf(`{"device_code":%q}`, device)
	for range 2 {
		w := httptest.NewRecorder()
		d.poll(w, httptest.NewRequest("POST", origin+desktopPath+"/token", strings.NewReader(body)))
		var grant struct {
			Access        string `json:"access_token"`
			Refresh       string `json:"refresh_token"`
			Conversations bool
		}
		if json.Unmarshal(w.Body.Bytes(), &grant) != nil || grant.Access == "" || !grant.Conversations {
			t.Fatal("wrong scope on exchange or renewal")
		}
		token = grant.Access
		body = fmt.Sprintf(`{"refresh_token":%q}`, grant.Refresh)
	}
	call := func(path, body, omit string, want int) {
		t.Helper()
		method := "GET"
		if body != "" {
			method = "POST"
		}
		r := browserRequest(method, origin+path, origin, body, &http.Cookie{Name: "browser", Value: "ignored"})
		r.Header.Set("Authorization", "Bearer "+token)
		r.Header.Set("X-Auth-Request-User", "other")
		if omit != "" {
			r.Header.Del(omit)
		}
		w := httptest.NewRecorder()
		if !d.serve(handler, w, r) || w.Code != want || strings.Contains(w.Body.String(), "console_ticket") {
			t.Errorf("%s %s omitted %s: got %d %s", method, path, omit, w.Code, w.Body.String())
		}
	}
	upload, _ := json.Marshal(map[string]any{"project_id": "prj_one", "idempotency_key": "send", "instruction": "read", "attachments": []shared.PromptFile{{Name: "file.csv", Content: make([]byte, shared.HandoffLimit)}}, "screenshots": []shared.ReviewScreenshot{{Content: []byte("image"), Note: "shot"}}})
	call(fixture.Conversations.Send.Path, string(upload), "", 200)
	for _, bad := range []string{`{"instruction":" ","idempotency_key":"send"}`, `{"instruction":"test","idempotency_key":"send","workspace_id":"other"}`, `{"instruction":"test"}`} {
		call("/ui-api/work-items", `{"project_id":"prj_one","kind":"software","empty_thread":true,"idempotency_key":"draft","first_prompt":`+bad+`}`, "", 403)
	}
	call(fixture.Conversations.Archive.Path, `{"project_id":"prj_one","archived":false}`, "", 200)
	for _, bad := range []string{`{"project_id":"prj_one"}`, `{"archived":true}`, `{"project_id":"prj_one","archived":null}`, `{"project_id":"prj_one","archived":true,"state":"draft"}`} {
		call(fixture.Conversations.Archive.Path, bad, "", 403)
	}
	for _, path := range fixture.Conversations.Reads {
		call(path, "", "", 200)
	}
	for _, step := range []post{fixture.Conversations.Create, fixture.Conversations.First, fixture.Conversations.Send, fixture.Conversations.Archive, fixture.Conversations.Start} {
		call(step.Path, string(step.Body), "", 200)
		for _, name := range []string{"Origin", "Content-Type", "X-Workbench-Request"} {
			call(step.Path, string(step.Body), name, 403)
		}
	}
	for _, path := range []string{"/ui-api/work-items/work_1/files?project_id=a", "/ui-api/work-items?project_id=a&project_id=b", "/ui-api/work-items?project_id=a&audit=1", "/ui-api/work-items/work_1/attempts/a/history/events?project_id=a&after=-1", "/ui-api/workspaces/ws_1/history", "/ui-api/work-items/work%5F1/attempts?project_id=a"} {
		call(path, "", "", 403)
	}
	for _, path := range []string{"/ui-api/workspaces", "/ui-api/workspaces/ws_1/desktop-pair", "/ui-api/work-items/work_1/cancel", "/ui-api/work-items/work_1/run", "/ui-api/work-items/work_1/continue?extra=1"} {
		call(path, string(fixture.Conversations.Send.Body), "", 403)
	}
	call("/ui-api/work-items", `{"project_id":"p","instruction":"job","kind":"software","idempotency_key":"test"}`, "", 403)
}

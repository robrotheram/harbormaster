package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"agent-workbench/assistant/protocol"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func TestMatrixPersonalLink(t *testing.T) {
	s, rt := setup(t)
	const alice = "alice@example.com"
	const account = "/v1/today/matrix"
	const sender = "@alice:example.org"
	const room = "!one:example.org"
	const bot = "@assistant:example.org"
	const setupBody = `{"action":"link","sender":"@alice:example.org"}`
	dashboard := func(body string, status int) string {
		t.Helper()
		res := humanRequest(t, s, alice, "POST", account, body)
		checkStatus(t, res, status)
		var data struct{ Code, Sender string }
		if status == 200 {
			decodeResponse(t, res, &data)
		}
		return data.Code + data.Sender
	}
	dashboard(setupBody, 404)
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req protocol.Request
		if json.NewDecoder(r.Body).Decode(&req) != nil || req.Move != nil || req.Owner != matrixDigest("user_alice_example_com") {
			t.Error("unexpected order request")
		}
		slices.Reverse(req.Eligible)
		shared.JSON(w, 200, protocol.Order{IDs: req.Eligible, Revision: 1})
	}))
	defer remote.Close()
	var err error
	s.cfg.Assistant, err = protocol.NewClient(remote.URL, strings.Repeat("a", 32))
	if err != nil {
		t.Fatal(err)
	}
	if ok, err := s.Store.SaveMatrixSettings(t.Context(), store.MatrixConfig{}, store.MatrixConfig{Bot: bot}); err != nil || !ok {
		t.Fatal(err)
	}
	s.cfg.MatrixToken = strings.Repeat("b", 32)
	now := time.Now()
	s.now = func() time.Time { return now }
	checkStatus(t, request(t, s, "POST", account, setupBody), 404)
	checkStatus(t, request(t, s, "POST", protocol.MatrixPath, "{}"), 401)
	checkStatus(t, domainRequest(t, s, s.cfg.MatrixToken, "GET", "/v1/today", ""), 401)
	command := func(cmd, from, where, code, binding string, status int) protocol.MatrixResponse {
		t.Helper()
		payload, _ := json.Marshal(protocol.MatrixRequest{Revision: 1, Command: cmd, Bot: bot, Sender: from, Room: where, Code: code, Binding: binding})
		res := domainRequest(t, s, s.cfg.MatrixToken, "POST", protocol.MatrixPath, string(payload))
		checkStatus(t, res, status)
		var result protocol.MatrixResponse
		if status == 200 {
			decodeResponse(t, res, &result)
		}
		return result
	}
	command("invite", sender, room, "", "", 404)
	first := dashboard(setupBody, 200)
	if first == "" {
		t.Fatal("no code")
	}
	command("invite", sender, room, "", "", 200)
	now = now.Add(11 * time.Minute)
	command("link", sender, room, first, "", 404)
	code := dashboard(setupBody, 200)
	command("link", "@bob:example.org", room, code, "", 404)
	command("link", sender, room, first, "", 404)
	command("link", sender, room, code, "", 200)
	command("link", sender, room, code, "", 404)
	dashboard(setupBody, 409)
	if dashboard(`{"action":"status"}`, 200) != sender {
		t.Fatal("missing link")
	}
	command("today", sender, "!another:example.org", "", "", 404)
	command("today", "@bob:example.org", room, "", "", 404)
	project := domainProject(t, s, "shop")
	addProjectMembers(t, s, project.ID, alice)
	for _, title := range []string{"Cart", "Shipping"} {
		f := store.Feature{ID: title, ProjectID: project.ID, Stage: "integrated", FeatureBrief: store.FeatureBrief{Title: title, Owner: "user_alice_example_com"}}
		if err := s.Store.SaveFeature(t.Context(), &f, nil, ""); err != nil {
			t.Fatal(err)
		}
	}
	response := command("today", sender, room, "", "", 200)
	if len(response.Items) != 2 || response.Items[0].Title != "Shipping" || response.Binding == "" || rt.starts != 0 {
		t.Fatal(response)
	}
	command("check", sender, room, "", response.Binding, 200)
	checkStatus(t, request(t, s, "POST", "/v1/projects/"+project.ID+"/members", `{"email":"alice@example.com","role":"member","revision":2,"action":"revoke"}`), 200)
	if len(command("today", sender, room, "", "", 200).Items) != 0 {
		t.Fatal("revoked project leaked")
	}
	dashboard(`{"action":"unlink"}`, 200)
	command("today", sender, room, "", "", 404)
	command("link", sender, room, dashboard(setupBody, 200), "", 200)
	command("check", sender, room, "", response.Binding, 404)
	command("unlink", sender, room, "", "", 200)
	if dashboard(`{"action":"status"}`, 200) != "" {
		t.Fatal("still linked")
	}
}

func TestOperatorMatrixConfiguration(t *testing.T) {
	s, _ := setup(t)
	s.cfg.Assistant = &protocol.Client{}
	s.cfg.MatrixToken = strings.Repeat("c", 32)
	s.cfg.DashboardLocalOperatorToken = "operator"
	s.cfg.CredentialKeys = CredentialKeys{Active: "dev", Keys: map[string]string{"dev": strings.Repeat("k", 32)}}
	const path = "/v1/today/matrix/settings"
	index := domainRequest(t, s, "operator", "GET", "/v1/projects", "")
	checkStatus(t, index, 200)
	if !strings.Contains(index.Body.String(), `"matrix_enabled":true`) {
		t.Fatal("Matrix tab not enabled")
	}
	memberStatus := func() string {
		t.Helper()
		r := humanRequest(t, s, "alice@example.org", "POST", "/v1/today/matrix", `{"action":"status"}`)
		checkStatus(t, r, 200)
		var account struct{ Bot string }
		decodeResponse(t, r, &account)
		return account.Bot
	}
	if memberStatus() != "" {
		t.Fatal("unexpected bot before setup")
	}
	const body = `{"action":"save","homeserver":"https://hs.example.org/","bot":"@bot:example.org","token":"secret-for-device","revision":0}`
	const status = `{"action":"status"}`
	checkStatus(t, humanRequest(t, s, "alice@example.org", "POST", path, body), 404)
	checkStatus(t, request(t, s, "POST", path, body), 404)
	checkStatus(t, domainRequest(t, s, "operator", "POST", protocol.MatrixConfigPath, status), 401)
	admin := func(body string, want int) string {
		t.Helper()
		r := domainRequest(t, s, "operator", "POST", path, body)
		checkStatus(t, r, want)
		if strings.Contains(r.Body.String(), "secret-for-device") || strings.Contains(r.Body.String(), "credential") {
			t.Fatal("token leaked")
		}
		return r.Body.String()
	}
	admin(strings.Replace(body, "https://", "http://", 1), 400)
	admin(body, 200)
	if memberStatus() != "@bot:example.org" {
		t.Fatal("missing bot for personal linking")
	}
	admin(body, 409)
	cfg, err := s.Store.MatrixSettings(t.Context())
	if err != nil || !strings.HasPrefix(cfg.Credential, "dev:") || strings.Contains(cfg.Credential, "secret-for-device") {
		t.Fatal("missing encrypted token", err)
	}
	poll := func(report string) protocol.MatrixConfig {
		t.Helper()
		r := domainRequest(t, s, s.cfg.MatrixToken, "POST", protocol.MatrixConfigPath, report)
		checkStatus(t, r, 200)
		var got protocol.MatrixConfig
		decodeResponse(t, r, &got)
		return got
	}
	if got := poll(`{"status":"idle","revision":-1}`); got.Bot != "@bot:example.org" || got.Homeserver != "https://hs.example.org" || got.Token != "secret-for-device" || got.Revision != 1 {
		t.Fatal("settings not delivered")
	}
	if got := poll(`{"status":"connected","revision":1}`); got.Token != "" || !strings.Contains(admin(status, 200), `"status":"connected"`) {
		t.Fatal("bad status")
	}
	admin(`{"action":"remove","revision":1}`, 200)
	if got := poll(`{"status":"connected","revision":1}`); got.Token != "" || got.Revision != 2 || got.Bot != "" {
		t.Fatal("bot still configured")
	}
}

func TestMatrixLoginHandoff(t *testing.T) {
	s, _ := setup(t)
	s.cfg.Assistant = &protocol.Client{}
	s.cfg.MatrixToken = strings.Repeat("c", 32)
	s.cfg.DashboardLocalOperatorToken = "operator"
	s.cfg.CredentialKeys = CredentialKeys{Active: "dev", Keys: map[string]string{"dev": strings.Repeat("k", 32)}}
	const path = "/v1/today/matrix/settings"
	const body = `{"action":"login","homeserver":"https://hs.example.org","bot":"@bot:example.org","token":"one-use","revision":0}`
	checkStatus(t, humanRequest(t, s, "alice@example.org", "POST", path, body), 404)
	poll := func(reply *protocol.MatrixLoginResult) protocol.MatrixConfig {
		data, _ := json.Marshal(protocol.MatrixReport{Status: "idle", Revision: 0, Login: reply})
		r := domainRequest(t, s, s.cfg.MatrixToken, "POST", protocol.MatrixConfigPath, string(data))
		checkStatus(t, r, 200)
		var c protocol.MatrixConfig
		decodeResponse(t, r, &c)
		return c
	}
	for _, wrong := range []bool{true, false} {
		done := make(chan *httptest.ResponseRecorder, 1)
		go func() { done <- domainRequest(t, s, "operator", "POST", path, body) }()
		var login *protocol.MatrixLogin
		for deadline := time.Now().Add(3 * time.Second); login == nil && time.Now().Before(deadline); {
			time.Sleep(time.Millisecond)
			login = poll(nil).Login
		}
		if login == nil || login.ID == "" || login.LoginToken != "one-use" || login.Bot != "@bot:example.org" || login.Homeserver != "https://hs.example.org" {
			t.Fatal("missing login request")
		}
		if poll(&protocol.MatrixLoginResult{ID: "stale", Token: "unexpected"}).Login != nil {
			t.Fatal("repeated handoff")
		}
		checkStatus(t, domainRequest(t, s, "operator", "POST", path, body), 409)
		poll(&protocol.MatrixLoginResult{ID: login.ID, WrongAccount: wrong, Token: "new-device"})
		r := <-done
		if strings.Contains(r.Body.String(), "one-use") || strings.Contains(r.Body.String(), "new-device") || s.matrixState.report.Login != nil {
			t.Fatal("leaked sign-in credential")
		}
		if wrong {
			checkStatus(t, r, 400)
			if !strings.Contains(r.Body.String(), "MATRIX_ACCOUNT_MISMATCH") || poll(nil).Revision != 0 {
				t.Fatal("wrong account saved")
			}
			continue
		}
		checkStatus(t, r, 200)
		if c := poll(nil); c.Revision != 1 || c.Token != "new-device" {
			t.Fatal("device token not saved")
		}
	}
	checkStatus(t, domainRequest(t, s, "operator", "POST", path, body), 409)
}

func TestMatrixQuestionApproval(t *testing.T) {
	s, rt := setup(t)
	s.cfg.Assistant = &protocol.Client{}
	s.cfg.MatrixToken = strings.Repeat("m", 32)
	const alice = "alice@example.com"
	const account = "/v1/today/matrix"
	const bot = "@bot:example.org"
	now := time.Now()
	s.now = func() time.Time { return now }
	if ok, err := s.Store.SaveMatrixSettings(t.Context(), store.MatrixConfig{}, store.MatrixConfig{Bot: bot}); err != nil || !ok {
		t.Fatal(err)
	}
	shop := domainProject(t, s, "Shop")
	hidden := domainProject(t, s, "Private")
	addProjectMembers(t, s, shop.ID, alice)
	for _, project := range []shared.Project{shop, hidden} {
		item, _, err := s.Store.CreatePlannedTask(t.Context(), shared.BoardCreate{ProjectID: project.ID, Title: "Fix CVEs and improve performance", Description: "- Audit dependencies\n- Profile key flows", IdempotencyKey: "test-task"}, "", nil, now)
		if err != nil {
			t.Fatal(err)
		}
		b, err := s.Store.BoardItem(t.Context(), project.ID, item.ID)
		if err != nil {
			t.Fatal(err)
		}
		b.Stage = "running"
		if err = s.Store.SaveBoardItem(t.Context(), b, b.Revision); err != nil {
			t.Fatal(err)
		}
	}
	q := protocol.MatrixRequest{Revision: 1, Bot: bot, Sender: "@alice:example.org", Room: "!workspace:example.org", Event: "$question", Command: "tasks"}
	ask := func(req protocol.MatrixRequest, status int) protocol.MatrixResponse {
		data, _ := json.Marshal(req)
		r := domainRequest(t, s, s.cfg.MatrixToken, "POST", protocol.MatrixPath, string(data))
		checkStatus(t, r, status)
		var response protocol.MatrixResponse
		if status == 200 {
			decodeResponse(t, r, &response)
		}
		return response
	}
	confirm := func(action, token string, status int) {
		data, _ := json.Marshal(map[string]string{"action": action, "claim": token})
		r := humanRequest(t, s, alice, "POST", account, string(data))
		checkStatus(t, r, status)
		if status == 200 && (!strings.Contains(r.Body.String(), q.Sender) || strings.Contains(r.Body.String(), token)) {
			t.Fatal("invalid approval")
		}
	}
	offer := ask(q, 200)
	if offer.Claim == "" || len(offer.Tasks) != 0 || offer.Binding != "" {
		t.Fatal("exposed tasks before approval")
	}
	confirm("preview", offer.Claim, 200)
	now = now.Add(11 * time.Minute)
	confirm("approve", offer.Claim, 404)
	offer = ask(q, 200)
	confirm("approve", offer.Claim, 200)
	confirm("approve", offer.Claim, 404)
	poll := func() *protocol.MatrixRequest {
		r := domainRequest(t, s, s.cfg.MatrixToken, "POST", protocol.MatrixConfigPath, `{"revision":1,"status":"connected"}`)
		checkStatus(t, r, 200)
		var config protocol.MatrixConfig
		decodeResponse(t, r, &config)
		return config.Resume
	}
	resumed := poll()
	if resumed == nil || resumed.Binding == "" || resumed.Event != q.Event || resumed.Room != q.Room || poll() != nil {
		t.Fatal("did not resume once")
	}
	got := ask(*resumed, 200)
	if got.Total != 1 || len(got.Tasks) != 1 || got.Tasks[0].Project != "Shop" || got.Tasks[0].State != "planned" || got.Tasks[0].Stage != "running" || !strings.Contains(got.Tasks[0].Description, "Profile") || rt.starts != 0 {
		t.Fatal(got)
	}
	q.Number = got.Tasks[0].Number
	q.Project = "shop"
	if q.Number == 0 || ask(q, 200).Total != 1 {
		t.Fatal("missing task")
	}
	q.Project = "Private"
	if ask(q, 200).Total != 0 {
		t.Fatal("private project exposed")
	}
	checkStatus(t, request(t, s, "POST", "/v1/projects/"+shop.ID+"/members", `{"email":"alice@example.com","role":"member","revision":2,"action":"revoke"}`), 200)
	if ask(*resumed, 200).Total != 0 {
		t.Fatal("revoked project exposed")
	}
	checkStatus(t, humanRequest(t, s, alice, "POST", account, `{"action":"unlink"}`), 200)
	ask(*resumed, 404)
}

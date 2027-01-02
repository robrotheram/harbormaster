package dashboard

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"agent-workbench/internal/shared"
)

func TestDesktopManagementGrant(t *testing.T) {
	var f struct {
		Origin     string
		Management struct {
			Decision string
			Reads    []string
			Posts    []struct {
				Path string
				Body json.RawMessage
			}
			Upload struct {
				Path, Type, Data string
			}
		}
	}
	data, err := os.ReadFile("testdata/desktop-auth.json")
	if err != nil || json.Unmarshal(data, &f) != nil || f.Management.Decision != "manage" {
		t.Fatal("missing management contract", err)
	}
	m := f.Management
	user := dashboardUser{ID: "user_one", Email: "operator@example.com"}
	d := newDesktopAuth(f.Origin, strings.TrimPrefix(f.Origin, "https://"), "test")
	key := strings.Repeat("k", 32)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h, err := shared.VerifyHumanAccess(key, strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "), time.Now())
		if err != nil || h.ID != shared.SubscriptionIdentity(d.issuer, user.ID) || r.Header.Get("Cookie") != "" {
			t.Error("missing human claim or forwarded cookies")
		}
		if r.Method == "POST" {
			body, err := io.ReadAll(r.Body)
			if strings.HasSuffix(r.URL.Path, "/upload") {
				if err != nil || r.Header.Get("Content-Type") != m.Upload.Type || string(body) != m.Upload.Data {
					t.Error("upload bytes or media type changed")
				}
			} else if err != nil || r.Header.Get("Content-Type") != "application/json" || !json.Valid(body) {
				t.Error("invalid JSON change")
			}
		}
		shared.JSON(w, 200, map[string]string{"route": r.URL.RequestURI()})
	}))
	defer server.Close()
	handler, err := NewHostedInteractiveHandler(server.URL, server.URL, strings.Repeat("r", 32), key)
	if err != nil {
		t.Fatal(err)
	}
	for _, decision := range []string{"connect", m.Decision} {
		managed := decision == "manage"
		device, code := d.start()
		approval := fmt.Sprintf(`{"decision":%q,"user_id":%q,"user_code":%q,"remember":true}`, decision, user.ID, code)
		w := httptest.NewRecorder()
		d.browser(w, browserRequest("POST", f.Origin+desktopPath, f.Origin, approval, nil), user)
		if w.Code != 204 {
			t.Fatal(w.Code)
		}
		var token string
		input := fmt.Sprintf(`{"device_code":%q}`, device)
		for range 2 {
			w = httptest.NewRecorder()
			d.poll(w, browserRequest("POST", f.Origin+desktopPath+"/token", f.Origin, input, nil))
			var result struct {
				Access        string `json:"access_token"`
				Refresh       string `json:"refresh_token"`
				Management    bool
				ReviewOutputs bool `json:"review_outputs"`
			}
			if json.Unmarshal(w.Body.Bytes(), &result) != nil || result.Management != managed || result.ReviewOutputs != managed || result.Access == "" || result.Refresh == "" {
				t.Fatal("changed access on exchange or renewal")
			}
			token = result.Access
			input = fmt.Sprintf(`{"refresh_token":%q}`, result.Refresh)
		}
		call := func(path, body, media, omit string, want int) {
			t.Helper()
			method := "GET"
			if body != "" {
				method = "POST"
			}
			r := browserRequest(method, f.Origin+path, f.Origin, body, &http.Cookie{Name: "browser", Value: "ignored"})
			r.Header.Set("Authorization", "Bearer "+token)
			r.Header.Set("Content-Type", media)
			r.Header.Del(omit)
			w := httptest.NewRecorder()
			if !d.serve(handler, w, r) || w.Code != want {
				t.Errorf("%s %s %s without %q: got %d %s, want %d", decision, method, path, omit, w.Code, w.Body.String(), want)
			}
		}
		want := 403
		if managed {
			want = 200
		}
		for _, path := range m.Reads {
			call(path, "", "", "", want)
		}
		for _, post := range m.Posts {
			call(post.Path, string(post.Body), "application/json", "", want)
			for _, omit := range []string{"Origin", "Content-Type", "X-Workbench-Request"} {
				call(post.Path, string(post.Body), "application/json", omit, 403)
			}
		}
		call(m.Upload.Path, m.Upload.Data, m.Upload.Type, "", want)
		for _, omit := range []string{"Origin", "Content-Type", "X-Workbench-Request"} {
			call(m.Upload.Path, m.Upload.Data, m.Upload.Type, omit, 403)
		}
	}
}

func TestDesktopManagementBounds(t *testing.T) {
	const origin = "https://dashboard.example.test"
	const checkout = "/ui-api/projects/prj_one/checkouts/work_1/repository"
	const analysis = "/ui-api/projects/prj_one/analysis/"
	const project = "?project_id=prj_one"
	const worker = "/ui-api/workspaces/ws_one/"
	for path, body := range map[string]string{
		"/ui-api/work-items/work_1/attempts/a/changes?project_id=p&after=x":       "",
		"/ui-api/work-items/work_1/artifacts/a/content?project_id=p&project_id=q": "",
		"/ui-api/work-items/work_1/artifacts/a/content":                           "",
		"/ui-api/work-items/work_1/files":                                         "",
		"/ui-api/work-items/work_1/files?project_id=p&path=test":                  "",
		"/ui-api/work-items/work_1/files?project_id=p":                            `{"path":"../secret"}`,
		"/ui-api/work-items/work_1/files?project_id=q":                            `{"path":"work-requests/private.md"}`,
		"/ui-api/work-items/work_1/files?project_id=r":                            `{"path":"a","content":"unexpected"}`,
		worker + "analysis/artifacts/test/delete" + project:                       `{}`,
		worker + "analysis/artifacts/test/data" + project:                         `{"limit":51}`,
		worker + "analysis/artifacts/test/data?project_id=p":                      `{"sql":"select 1"}`,
		worker + "analysis/artifacts/test/data?project_id=q":                      `null`,
		worker + "analysis/artifacts/test":                                        "",
		checkout:                                                                  `{"review":{"action":"approve"}}`,
		checkout + "?project_id=p":                                                `{"review":{"action":"approval-preview"}}`,
		worker + "start-readiness?project_id=other":                               "",
		worker + "desktop-pair":                                                   `{"idempotency_key":"one"}`,
		worker + "stop":                                                           `{"idempotency_key":"one","force":true}`,
		worker + "delete":                                                         `{"confirm_id":"ws_two"}`,
		worker + "settings":                                                       `{"idle_timeout_minutes":10,"admin":true}`,
		worker + "update":                                                         `{"idempotency_key":"update"}{}`,
		worker + "update-preference":                                              `{}`,
		"/ui-api/workspaces":                                                      `{"project_id":"one","idempotency_key":"one","project_agent":true}`,
		"/ui-api/connection-profiles":                                             `{}`,
		"/ui-api/projects/one/build-spaces?other=1":                               "",
		"/ui-api/projects/one/build-spaces":                                       `{"id":"space","work":"work_1","user_id":"someone"}`,
		analysis + "sources" + project:                                            `{"connection":{}}`,
		analysis + "sources/delete" + project:                                     `{"id":"source_1"}`,
		analysis + "import" + project:                                             `{"source":"one","target":{"password":"secret"}}`,
		analysis + "datasets?project_id=other":                                    "",
		analysis + "datasets" + project + "&project_id=prj_one":                   "",
		analysis + "datasets/dataset%5F1/schema" + project:                        "",
		analysis + "datasets/dataset_1/delete" + project:                          `null`,
		analysis + "datasets/dataset_1/preview" + project:                         `{"sql":"select *"}`,
		analysis + "datasets/upload" + project + "&name=test.csv":                 `{}`,
	} {
		method := "GET"
		if body != "" {
			method = "POST"
		}
		r := browserRequest(method, origin+path, origin, body, nil)
		if desktopManagement(r, origin) {
			t.Errorf("allowed %s %s", method, path)
		}
	}
	for _, body := range []string{
		`{"review":{"action":"approval-preview","file_side":"before"}}`,
		`{"review":{"action":"approval-preview","targets":{}}}`,
		`{"review":{"action":"approval-preview","path":"file"}}`,
		`{"review":{"action":"approval-preview","path":"../other","version":"` + strings.Repeat("a", 64) + `"}}`,
		`{"review":{"action":"approval-preview"},"remote":"external"}`,
		`{"review":{"action":"integrate"}}`,
	} {
		if desktopManagement(browserRequest("POST", origin+checkout, origin, body, nil), origin) {
			t.Errorf("allowed %s", body)
		}
	}
	for _, tc := range []struct {
		name string
		size int64
	}{
		{"report.csv", 0}, {"report.csv", -1}, {"report.csv", shared.AnalysisUploadLimit + 1},
		{"report.txt", 10}, {"..%2Freport.csv", 10}, {"report.csv&name=b.csv", 10},
	} {
		r := browserRequest("POST", origin+analysis+"datasets/upload"+project+"&name="+tc.name, origin, "test", nil)
		r.Header.Set("Content-Type", "application/octet-stream")
		r.ContentLength = tc.size
		if desktopManagement(r, origin) {
			t.Errorf("allowed upload %+v", tc)
		}
	}
}

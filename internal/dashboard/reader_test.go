package dashboard

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"agent-workbench/internal/shared"
)

func TestDesktopReaderReauthorizesValidators(t *testing.T) {
	const origin = "https://example.test"
	d := newDesktopAuth(origin, "example.test", "workos:client_test")
	d.sessions["hmd_test"] = &desktopGrant{user: dashboardUser{ID: "user_one", Email: "operator@example.com"}, expires: time.Now().Add(time.Minute)}
	key := strings.Repeat("k", 32)
	want := shared.SubscriptionIdentity(d.issuer, "user_one")
	var reads atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h, err := shared.VerifyHumanAccess(key, strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "), time.Now())
		if err != nil || h.ID != want || r.Header.Get("X-Workbench-Subscription-User") != want || r.Header.Get("If-None-Match") != "" || r.Header.Get("Cookie") != "" || r.URL.RequestURI() != "/v1/board?project_id=prj_one" {
			t.Error("unexpected request or missing verified identity")
		}
		n := reads.Add(1)
		if n > 3 {
			w.WriteHeader(403)
			return
		}
		fmt.Fprintf(w, `{"items":[{"id":"work_1","project_id":"prj_one","title":"Issue %t","work":{"instructions":"secret"}}]}`, n == 3)
	}))
	defer upstream.Close()
	next, err := NewHostedInteractiveHandler(upstream.URL, upstream.URL, strings.Repeat("r", 32), key)
	if err != nil {
		t.Fatal(err)
	}
	read := func(tag string, code int) string {
		t.Helper()
		r := httptest.NewRequest("GET", origin+"/ui-api/board?project_id=prj_one", nil)
		r.Header.Set("Accept", readerType)
		r.Header.Set("Authorization", "Bearer hmd_test")
		r.Header.Set("Cookie", "forged")
		r.Header.Set("If-None-Match", tag)
		r.Header.Set("X-Workbench-Subscription-User", "forged")
		w := httptest.NewRecorder()
		if !d.serve(next, w, r) || w.Code != code {
			t.Fatalf("got HTTP %d %s, want %d", w.Code, w.Body, code)
		}
		if code == 200 && (w.Header().Get("Content-Type") != readerType || w.Header().Get("Cache-Control") != "private, no-cache" || !strings.Contains(w.Body.String(), "Issue") || strings.Contains(w.Body.String(), "secret")) {
			t.Fatalf("invalid representation %v %s", w.Header(), w.Body)
		}
		if code == 304 && w.Body.Len() != 0 {
			t.Fatal("304 returned data")
		}
		return w.Header().Get("ETag")
	}
	tag := read("", 200)
	if tag == "" || read(tag, 304) != tag {
		t.Fatal("missing validator")
	}
	updated := read(tag, 200)
	if updated == tag {
		t.Fatal("did not detect update")
	}
	if read(updated, 403) != "" || reads.Load() != 4 {
		t.Fatal("revoked membership bypassed")
	}
}

func TestReaderDesignOverview(t *testing.T) {
	data := []byte(`{"project_id":"prj_one","overview_title":"System","source":"flowchart LR\nA-->B","diagrams":[{"id":"detail","title":"Detail","source":"sequenceDiagram\nA->>B: hi"}],"turns":[{"text":"private notes"}]}`)
	result, err := prepareRead(t.Context(), "/projects/prj_one/design-room", data, nil)
	if err != nil {
		t.Fatal(err)
	}
	room := result.(readerRoom)
	if len(room.Diagrams) != 2 || room.Diagrams[0].ID != "overview" || room.Diagrams[0].Reader.Markdown == "" || room.Diagrams[1].ID != "detail" {
		t.Fatal("missing saved views", room)
	}
	encoded, err := json.Marshal(room)
	if err != nil || strings.Contains(string(encoded), "private notes") {
		t.Fatal("exposed unrelated room fields", err)
	}
}

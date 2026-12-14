package shared

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPolicyJSON(t *testing.T) {
	for _, raw := range []string{
		`{"model":"one","model":"two"}`,
		`{"obj":[{"Mode":"one","mode":"two"}]}`,
		`{"model":"one","\u006dodel":"two"}`,
		`{"K":1,"K":2}`,
		`{}{}`,
		`[]`,
	} {
		if _, err := PolicyJSON([]byte(raw)); err == nil {
			t.Errorf("accepted %s", raw)
		}
	}
	raw := `{"n":9007199254740993,"params":{"flag":null}}`
	object, err := PolicyJSON([]byte(raw))
	if err != nil {
		t.Fatal(err)
	}
	canonical, err := json.Marshal(object)
	if err != nil || string(canonical) != raw {
		t.Fatalf("re-encoding lost data: %s (%v)", canonical, err)
	}
}

func TestReadProjectRPCRejectsInvalidCalls(t *testing.T) {
	for _, tc := range []struct {
		body   string
		status int
	}{
		{`{"method":"ping","METHOD":"tools/call"}`, 400},
		{`{"method":"ping"}` + strings.Repeat(" ", 512<<10), 400},
		{`{"method":"resources/list"}`, 403},
		{`{"method":"tools/call"}`, 403},
		{`{"method":"tools/call","params":{"name":"project_list"}}`, 403},
	} {
		r := httptest.NewRequest("POST", "/mcp", strings.NewReader(tc.body))
		w := httptest.NewRecorder()
		if body, ok := ReadProjectRPC(w, r); ok || body != nil || w.Code != tc.status {
			t.Errorf("request %.60s: forwarded=%v, status=%d, want %d", tc.body, ok, w.Code, tc.status)
		}
	}
}

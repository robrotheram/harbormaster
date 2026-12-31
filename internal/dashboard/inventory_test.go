package dashboard

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestInventoryReader(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer operator" || (r.URL.RawQuery != "project_id=p" && r.URL.Path != "/v1/projects/p/build-spaces") {
			t.Error("wrong credentials or project")
		}
		switch r.URL.Path {
		case "/v1/projects/p/build-spaces":
			fmt.Fprint(w, `{"items":[{"id":"group","name":"Research","work_ids":["work_a"],"instructions":"secret"}]}`)
		case "/v1/workspaces":
			fmt.Fprint(w, `{"items":[{"id":"ws_1","project_id":"p","name":"Build","console_ticket":"secret","connections":{"mode":"default","internal":"secret"}}]}`)
		case "/v1/projects/p/analysis/datasets":
			fmt.Fprint(w, `{"items":[{"dataset_id":"data_1","name":"Files","s3":{"bucket":"public","key":"secret"},"rows":["secret"]}]}`)
		default:
			t.Errorf("unexpected request %v", r.URL)
		}
	}))
	defer upstream.Close()
	h, err := NewInteractiveHandler(upstream.URL, upstream.URL, "operator")
	if err != nil {
		t.Fatal(err)
	}
	for path, want := range map[string]string{"workspaces?project_id=p": "Build", "projects/p/analysis/datasets?project_id=p": "Files", "projects/p/build-spaces": "Research"} {
		req := httptest.NewRequest("GET", "http://localhost/ui-api/"+path, nil)
		req.Header.Set("Accept", readerType)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != 200 || w.Header().Get("Content-Type") != readerType || w.Header().Get("ETag") == "" || !strings.Contains(w.Body.String(), want) || strings.Contains(w.Body.String(), "secret") {
			t.Fatalf("wrong reader response %d %s", w.Code, w.Body)
		}
	}
	for _, path := range []string{"projects/q/analysis/datasets?project_id=p", "projects/p/analysis/sources?project_id=p", "workspaces?templates=1&project_id=p", "workspaces?project_id=p&project_id=p"} {
		if inventoryRead(httptest.NewRequest("GET", "/ui-api/"+path, nil)) {
			t.Fatalf("unexpected inventory route %s", path)
		}
	}
}

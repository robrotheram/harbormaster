package api

import (
	"agent-workbench/internal/shared"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"agent-workbench/internal/store"
)

func TestProjectRepositoryBrowserAuthorization(t *testing.T) {
	s, _ := setup(t)
	s.Runtime = projectFilesNoRuntime{}
	s.cfg.ProjectTokens = map[string]string{"project-agent-token": "default"}
	const id = "forge_project"
	const commit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	const tree = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	const blob = "cccccccccccccccccccccccccccccccccccccccc"
	const root = "/v1/projects/default/repositories"
	remote := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.Header.Get("Authorization") != "Bearer forge-private-token" {
			t.Error("browser must use read-only requests with server-side credentials")
		}
		switch r.URL.Path {
		case "/repos/team/repo/commits":
			fmt.Fprintf(w, `[{"sha":%q,"commit":{"tree":{"sha":%q}}}]`, commit, tree)
		case "/repos/team/repo/git/trees/" + tree:
			fmt.Fprintf(w, `{"tree":[{"mode":"100644","path":"README.md","size":5,"sha":%q}]}`, blob)
		case "/repos/team/repo/git/blobs/" + blob:
			fmt.Fprint(w, `{"encoding":"base64","size":5,"content":"aGVsbG8="}`)
		default:
			t.Errorf("unexpected request %s", r.URL)
			http.NotFound(w, r)
		}
	}))
	defer remote.Close()
	previous := http.DefaultTransport
	http.DefaultTransport = remote.Client().Transport
	t.Cleanup(func() { http.DefaultTransport = previous })
	config := filepath.Join(t.TempDir(), "forge.json")
	hosts, _ := json.Marshal([]map[string]string{{"name": "office", "provider": "github", "api_url": remote.URL, "token": "forge-private-token"}})
	if err := os.WriteFile(config, hosts, 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WORKBENCH_FORGE_CONFIG", config)
	if err := s.Store.SaveForge(t.Context(), store.ForgeConnection{ID: id, Host: "office", Repository: "team/repo"}); err != nil {
		t.Fatal(err)
	}
	path := root + "/" + id + "/tree"
	if got := request(t, s, "GET", path, ""); got.Code != 404 {
		t.Fatalf("unlinked browse: %d", got.Code)
	}
	if got := request(t, s, "POST", root, `{"connection_id":"forge_project","enabled":true}`); got.Code != 200 {
		t.Fatal(got.Code, got.Body)
	}
	if got := domainRequest(t, s, "project-agent-token", "GET", path, ""); got.Code != 404 {
		t.Fatalf("agent browse: %d", got.Code)
	}
	foreign := domainProject(t, s, "elsewhere")
	if got := request(t, s, "GET", "/v1/projects/"+foreign.ID+"/repositories/"+id+"/tree", ""); got.Code != 404 {
		t.Fatalf("foreign browse: %d", got.Code)
	}
	member := "browser@example.com"
	if got := request(t, s, "POST", "/v1/projects/default/members", `{"email":"browser@example.com","role":"member","revision":0,"action":"invite"}`); got.Code != 200 {
		t.Fatal(got.Code, got.Body)
	}
	if got := humanRequest(t, s, member, "POST", "/v1/projects/default/accept-invitation", `{"revision":1}`); got.Code != 200 {
		t.Fatal(got.Code, got.Body)
	}
	if got := humanRequest(t, s, member, "GET", root, ""); got.Code != 200 || !strings.Contains(got.Body.String(), "team/repo") || strings.Contains(got.Body.String(), "forge-private-token") {
		t.Fatal(got.Code, got.Body)
	}
	if got := humanRequest(t, s, member, "POST", root, `{"connection_id":"forge_project","enabled":false}`); got.Code != 403 {
		t.Fatal(got.Code, got.Body)
	}
	if got := humanRequest(t, s, member, "GET", path, ""); got.Code != 200 || !strings.Contains(got.Body.String(), "README.md") {
		t.Fatal(got.Code, got.Body)
	}
	if got := humanRequest(t, s, member, "GET", root+"/"+id+"/file?name=README.md&commit="+commit, ""); got.Code != 200 || got.Body.String() != "hello" || !strings.HasPrefix(got.Header().Get("Content-Disposition"), "attachment") {
		t.Fatal(got.Code, got.Body)
	}
	if got := request(t, s, "POST", root, `{"connection_id":"forge_project","enabled":false}`); got.Code != 200 {
		t.Fatal(got.Code, got.Body)
	}
	if got := humanRequest(t, s, member, "GET", path, ""); got.Code != 404 {
		t.Fatalf("unlink did not revoke access: %d", got.Code)
	}
}

func TestProjectCreationRecordsAllRepositorySeeds(t *testing.T) {
	s, _ := setup(t)
	body := `{"name":"Services","idempotency_key":"repo-seed","repositories":[{"name":"api"},{"name":"web","remote":"https://example.org/team/web.git"}]}`
	first := request(t, s, "POST", "/v1/projects", body)
	var project shared.Project
	if first.Code != 201 || json.Unmarshal(first.Body.Bytes(), &project) != nil || len(project.Repositories) != 2 {
		t.Fatal(first.Code, first.Body.String())
	}
	for _, tc := range []struct {
		body string
		code int
	}{{body, 200}, {strings.Replace(body, "web", "ui", 1), 409}, {strings.Replace(body, "web", "API", 1), 400}, {strings.Replace(body, "https://example", "file://example", 1), 400}} {
		got := request(t, s, "POST", "/v1/projects", tc.body)
		if got.Code != tc.code {
			t.Fatal(got.Code, got.Body.String())
		}
	}
}

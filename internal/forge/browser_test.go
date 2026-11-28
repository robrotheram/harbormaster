package forge

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestBrowseGitProviders(t *testing.T) {
	const commit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	const tree = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	const blob = "cccccccccccccccccccccccccccccccccccccccc"
	for _, provider := range []string{"github", "gitlab"} {
		t.Run(provider, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if provider == "github" && r.Header.Get("Authorization") != "Bearer secret" ||
					provider == "gitlab" && r.Header.Get("PRIVATE-TOKEN") != "secret" {
					t.Error("missing forge account authentication")
				}
				uri := r.URL.EscapedPath()
				switch {
				case strings.HasSuffix(uri, "/branches/feature%2Fname"):
					fmt.Fprintf(w, `{"commit":{"sha":%q,"id":%q,"commit":{"tree":{"sha":%q}}}}`, commit, commit, tree)
				case strings.HasSuffix(uri, "/git/trees/"+tree):
					fmt.Fprintf(w, `{"tree":[{"path":"README.md","mode":"100644","size":5,"sha":%q},{"path":"link","mode":"120000","sha":%q}]}`, blob, blob)
				case strings.HasSuffix(uri, "/repository/tree"):
					if r.URL.Query().Get("ref") != commit || !strings.Contains(uri, "team%2Frepo") {
						t.Errorf("tree request not bound to the repository commit: %s", r.URL)
					}
					fmt.Fprintf(w, `[{"name":"README.md","mode":"100644","id":%q},{"name":"link","mode":"120000","id":%q}]`, blob, blob)
				case strings.HasSuffix(uri, "/blobs/"+blob):
					fmt.Fprint(w, `{"encoding":"base64","size":5,"content":"aGVsbG8="}`)
				default:
					t.Errorf("unexpected route %s", r.URL)
					http.NotFound(w, r)
				}
			}))
			defer server.Close()
			c := Client{Host: Host{Provider: provider, APIURL: server.URL, Token: "secret"}}
			dir, err := c.Browse(t.Context(), "team/repo", "feature/name", "", "", 1)
			if err != nil || dir.Commit != commit || len(dir.Items) != 2 || dir.Items[1].Kind != "symlink" {
				t.Fatalf("directory: %+v %v", dir, err)
			}
			data, err := c.BrowseFile(t.Context(), "team/repo", "feature/name", "", commit, "README.md", 1)
			if err != nil || string(data) != "hello" {
				t.Fatalf("file: %q %v", data, err)
			}
			if _, err = c.BrowseFile(t.Context(), "team/repo", "feature/name", "", commit, "link", 1); err == nil || err.Error() != "GIT_PATH_NOT_FOUND" {
				t.Fatalf("symlink was served: %v", err)
			}
			if _, err = c.BrowseFile(t.Context(), "team/repo", "feature/name", "", blob, "README.md", 1); err == nil || err.Error() != "GIT_BRANCH_CHANGED" {
				t.Fatalf("different commit was served: %v", err)
			}
		})
	}
}

package forge

import (
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"agent-workbench/internal/shared"
)

func TestBrowseGitProviders(t *testing.T) {
	const commit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	const tree = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	const blob = "cccccccccccccccccccccccccccccccccccccccc"
	for _, provider := range []string{"github", "gitlab"} {
		t.Run(provider, func(t *testing.T) {
			const content = "file contents"
			var size atomic.Int64
			size.Store(int64(len(content)))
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
					fmt.Fprintf(w, `{"tree":[{"path":"README.md","mode":"100644","size":%d,"sha":%q},{"path":"link","mode":"120000","sha":%q}]}`, size.Load(), blob, blob)
				case strings.HasSuffix(uri, "/repository/tree"):
					if r.URL.Query().Get("ref") != commit || !strings.Contains(uri, "team%2Frepo") {
						t.Errorf("tree request not bound to the repository commit: %s", r.URL)
					}
					fmt.Fprintf(w, `[{"name":"README.md","mode":"100644","id":%q},{"name":"link","mode":"120000","id":%q}]`, blob, blob)
				case strings.HasSuffix(uri, "/blobs/"+blob):
					fmt.Fprintf(w, `{"encoding":"base64","size":%d,"content":%q}`, size.Load(), base64.StdEncoding.EncodeToString([]byte(content)))
				default:
					t.Errorf("unexpected route %s", r.URL)
					http.NotFound(w, r)
				}
			}))
			defer server.Close()
			c := Client{HTTP: server.Client(), Host: Host{Provider: provider, APIURL: server.URL, Token: "secret"}}
			dir, err := c.Browse(t.Context(), "team/repo", "feature/name", "", "", 1)
			if err != nil || dir.Commit != commit || len(dir.Items) != 2 || dir.Items[1].Kind != "symlink" {
				t.Fatalf("directory: %+v %v", dir, err)
			}
			data, err := c.BrowseFile(t.Context(), "team/repo", "feature/name", "", commit, "README.md", 1)
			if err != nil || string(data) != content {
				t.Fatalf("file: %d bytes, %v", len(data), err)
			}
			if _, err = c.BrowseFile(t.Context(), "team/repo", "feature/name", "", commit, "link", 1); !hasCode(err, "GIT_PATH_NOT_FOUND") {
				t.Fatalf("symlink was served: %v", err)
			}
			if _, err = c.BrowseFile(t.Context(), "team/repo", "feature/name", "", blob, "README.md", 1); !hasCode(err, "GIT_BRANCH_CHANGED") {
				t.Fatalf("different commit was served: %v", err)
			}
			size.Store(shared.FileReviewLimit + 1)
			if _, err := c.BrowseFile(t.Context(), "team/repo", "feature/name", "", commit, "README.md", 1); !hasCode(err, "GIT_FILE_TOO_LARGE") {
				t.Fatalf("oversized blob: %v", err)
			}
		})
	}
}

func hasCode(err error, want string) bool {
	detail, ok := shared.ErrorDetails(err)
	return ok && detail.Code == want
}

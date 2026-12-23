package forge

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const (
	headSHA   = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	targetSHA = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	mergeSHA  = "cccccccccccccccccccccccccccccccccccccccc"
)

func reviewClient(t *testing.T, provider, prefix string, routes map[string]string) Client {
	t.Helper()
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.ContentLength != 0 ||
			(provider == "github" && r.Header.Get("Authorization") != "Bearer test-secret") ||
			(provider == "gitlab" && r.Header.Get("PRIVATE-TOKEN") != "test-secret") {
			t.Error("expected authenticated GET")
		}
		body, ok := routes[strings.TrimPrefix(r.RequestURI, prefix)]
		if !strings.HasPrefix(r.RequestURI, prefix) || !ok {
			t.Errorf("unexpected request %s", r.RequestURI)
			http.NotFound(w, r)
		} else if body == "" {
			http.Error(w, "private provider detail", http.StatusForbidden)
		} else {
			fmt.Fprint(w, body)
		}
	}))
	t.Cleanup(server.Close)
	return Client{HTTP: server.Client(), Host: Host{Provider: provider, APIURL: server.URL + prefix, Token: "test-secret"}}
}

func TestGitHubReview(t *testing.T) {
	const pull = `{"number":5,"title":"Last bike","state":"open","draft":true,"html_url":"https://unsafe.example",
	  "head":{"ref":"reserve","sha":"` + headSHA + `"},"base":{"ref":"release/2.5","sha":"` + targetSHA + `"},
	  "merge_commit_sha":"` + mergeSHA + `"}`
	const checks = `{"total_count":1,"check_runs":[{"name":"Concurrency","id":45,"head_sha":"` + headSHA + `",
	  "status":"completed","conclusion":"success","html_url":"https://unsafe.example/test-secret"}]}`
	const statuses = `{"total_count":1,"sha":"` + headSHA + `","statuses":[{"context":"Build","state":"success","target_url":"javascript:alert(1)"}]}`
	const commits = "/repos/team/api/commits/" + headSHA
	for _, tc := range []struct {
		name, runs, status, ci string
	}{
		{"all passed", checks, statuses, "passed"},
		{"checks only", checks, `{"sha":"` + headSHA + `","total_count":0,"statuses":[],"state":"pending"}`, "passed"},
		{"in progress", strings.Replace(checks, "completed", "in_progress", 1), statuses, "pending"},
		{"skipped check", strings.Replace(checks, "success", "skipped", 1), statuses, "unavailable"},
		{"failing status", checks, strings.Replace(statuses, "success", "failure", 1), "failed"},
		{"conflicting status", checks, strings.Replace(statuses, "{", `{"state":"failure",`, 1), "unavailable"},
		{"no status access", checks, "", "unavailable"},
		{"no check access", "", statuses, "unavailable"},
		{"failure even with partial data", strings.Replace(checks, "success", "failure", 1), "", "failed"},
		{"mismatched check", strings.Replace(checks, headSHA, mergeSHA, 1), statuses, "unavailable"},
		{"mismatched status", checks, strings.Replace(statuses, headSHA, targetSHA, 1), "unavailable"},
		{"missing page", strings.Replace(checks, "count\":1", "count\":101", 1), statuses, "unavailable"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := reviewClient(t, "github", "/api/v3", map[string]string{
				"/repos/team/api/pulls/5":            pull,
				commits + "/check-runs?per_page=100": tc.runs,
				commits + "/status?per_page=100":     tc.status,
			})
			r, err := c.Review(t.Context(), "team/api", 5)
			repoURL := strings.TrimSuffix(c.Host.APIURL, "/api/v3") + "/team/api"
			if err != nil || r.Provider != "github" || r.URL != repoURL+"/pull/5" || r.Title != "Last bike" ||
				r.Source != (Branch{"reserve", headSHA}) || r.Target != (Branch{"release/2.5", targetSHA}) ||
				r.State != "open" || !r.Draft || r.MergeCommit != "" || r.CI != tc.ci {
				t.Fatalf("review %+v, error %v", r, err)
			}
			if tc.runs != "" && (len(r.Checks) == 0 || r.Checks[0].URL != repoURL+"/runs/45") {
				t.Fatalf("missing check run link: %+v", r.Checks)
			}
			data, _ := json.Marshal(r)
			for _, secret := range []string{"test-secret", "unsafe.example", "javascript:", "private provider detail"} {
				if strings.Contains(string(data), secret) {
					t.Fatalf("leaked %s in review response", secret)
				}
			}
		})
	}
}

func TestGitLabReview(t *testing.T) {
	const repo = "office/team/api"
	const project = "/projects/office%2Fteam%2Fapi"
	const mr = `{"iid":12,"title":"Reserve","state":"merged","source_branch":"fix/bikes","target_branch":"release/2.5",
	  "sha":"` + headSHA + `","diff_refs":{"base_sha":"` + headSHA + `"},"squash_commit_sha":"` + mergeSHA + `",
	  "head_pipeline":{"id":98,"sha":"` + mergeSHA + `","status":"success","web_url":"https://unsafe.example"}}`
	for _, tc := range []struct {
		name, pipeline, target, ci string
	}{
		{"merged result", mr, targetSHA, "unavailable"},
		{"source tested", strings.Replace(mr, `"id":98,"sha":"`+mergeSHA, `"id":98,"sha":"`+headSHA, 1), targetSHA, "passed"},
		{"deleted target", mr, "", "unavailable"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			branch := ""
			if tc.target != "" {
				branch = `{"commit":{"id":"` + tc.target + `"}}`
			}
			c := reviewClient(t, "gitlab", "/office/gitlab/api/v4", map[string]string{
				project + "/merge_requests/12":                 tc.pipeline,
				project + "/repository/branches/release%2F2.5": branch,
			})
			r, err := c.Review(t.Context(), repo, 12)
			base := strings.TrimSuffix(c.Host.APIURL, "/api/v4") + "/" + repo
			if err != nil || r.Number != 12 || r.URL != base+"/-/merge_requests/12" || r.State != "merged" ||
				r.MergeCommit != mergeSHA || r.Target != (Branch{"release/2.5", tc.target}) ||
				r.Source != (Branch{"fix/bikes", headSHA}) || r.CI != tc.ci || len(r.Checks) != 1 ||
				r.Checks[0].URL != base+"/-/pipelines/98" || r.Checks[0].State != "passed" ||
				(tc.ci == "unavailable" && r.Checks[0].Commit != mergeSHA) {
				t.Fatalf("review %+v, error %v", r, err)
			}
		})
	}
}

func TestReviewValidation(t *testing.T) {
	c := reviewClient(t, "github", "", map[string]string{
		"/repos/team/api/branches/release%2F2.5": `{"commit":{"sha":"` + targetSHA + `"}}`,
		"/repos/team/api/pulls/1":                `{"number":1,"state":"open","head":{"ref":"fix","sha":"../../other"},"base":{"ref":"main","sha":"` + targetSHA + `"}}`,
		"/repos/team/api/pulls/2":                "",
	})
	if b, err := c.Branch(t.Context(), "team/api", "release/2.5"); err != nil || b != (Branch{"release/2.5", targetSHA}) {
		t.Fatal(b, err)
	}
	for _, name := range []string{"", "..", "foo/../bar", "main?x=1", "/foo", "a//b", "x.lock", "ab\ncd"} {
		if _, err := c.Branch(t.Context(), "team/api", name); !hasCode(err, "INVALID_REQUEST") {
			t.Fatalf("accepted unsafe branch %q", name)
		}
	}
	for _, test := range []struct {
		repo   string
		number int
		code   string
	}{
		{"../other", 1, "INVALID_REQUEST"},
		{"team/api", 0, "INVALID_REQUEST"},
		{"team/api", 1, "FORGE_RESPONSE_INVALID"},
		{"team/api", 2, "FORGE_HTTP_403"},
	} {
		if _, err := c.Review(t.Context(), test.repo, test.number); !hasCode(err, test.code) {
			t.Fatalf("expected %s, got %v", test.code, err)
		}
	}
	c.Host.APIURL = "https://api.github.com"
	if got := c.ReviewURL("team/api", 3); got != "https://github.com/team/api/pull/3" {
		t.Fatal(got)
	}
}

package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"agent-workbench/internal/forge"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

type reviewRuntime struct {
	*finishReviewRuntime
	verified bool
	source   string
}

func (rt *reviewRuntime) BrowseProject(ctx context.Context, project string, in shared.ProjectBrowseRequest) (int, []byte, error) {
	if in.Query.Review != nil {
		if in.Query.Review.Targets[""] != "release/2.4" {
			return 409, nil, nil
		}
		return rt.finishReviewRuntime.BrowseProject(ctx, project, in)
	}
	q := in.Query.Candidate
	out := shared.FeatureCandidate{Versions: map[string]string{q.WorkIDs[0]: rt.version}, Inputs: map[string]string{q.WorkIDs[0]: rt.version}, Repositories: []shared.FeatureTree{{Branch: q.Targets[""], Target: strings.Repeat("d", 40), Tree: strings.Repeat("c", 40), SourceHead: rt.source, Changed: true}}}
	if rt.verified {
		out.Landed = q.Landed
	}
	b, err := json.Marshal(out)
	return 200, b, err
}

func TestLinkedReviewPolicyAndIntegration(t *testing.T) {
	for _, mode := range []string{"local", "legacy-ci", "provider", "require-ci", "direct-ci"} {
		t.Run(mode, func(t *testing.T) {
			t.Parallel()
			exerciseLinkedReview(t, mode)
		})
	}
}

func exerciseLinkedReview(t *testing.T, mode string) {
	ctx := t.Context()
	s, base := setup(t)
	const project = "default"
	const root = "/v1/projects/default"
	const owner = "maya@example.com"
	const version = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	const head = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
	const target = "dddddddddddddddddddddddddddddddddddddddd"
	const mergedCommit = "cccccccccccccccccccccccccccccccccccccccc"
	rt := &reviewRuntime{finishReviewRuntime: &finishReviewRuntime{embeddedRuntime: base, status: 200, version: version}, source: head}
	s.Runtime = rt
	var failed, pending, moved, merged atomic.Bool
	var providerCalls atomic.Int32
	remote := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		providerCalls.Add(1)
		if r.Method != "GET" || r.Header.Get("Authorization") != "Bearer only-on-server" {
			t.Error("invalid upstream request")
		}
		switch r.URL.Path {
		case "/repos/team/reserve/pulls/82", "/repos/team/reserve/pulls/83":
			number := strings.TrimPrefix(r.URL.Path, "/repos/team/reserve/pulls/")
			sha := target
			if moved.Load() {
				sha = mergedCommit
			}
			fmt.Fprintf(w, `{"number":%s,"state":"open","title":"Reserve once","merged":%t,"merge_commit_sha":%q,"base":{"ref":"release/2.4","sha":%q},"head":{"ref":"task/bike","sha":%q}}`, number, merged.Load(), mergedCommit, sha, head)
		case "/repos/team/reserve/commits/" + head + "/check-runs":
			result := "success"
			if failed.Load() {
				result = "failure"
			} else if pending.Load() {
				result = "pending"
			}
			fmt.Fprintf(w, `{"total_count":1,"check_runs":[{"name":"Last bike","id":19,"head_sha":%q,"status":"completed","conclusion":%q}]}`, head, result)
		case "/repos/team/reserve/commits/" + head + "/status":
			fmt.Fprintf(w, `{"total_count":0,"sha":%q,"statuses":[]}`, head)
		default:
			t.Error(r.URL)
			http.NotFound(w, r)
		}
	}))
	defer remote.Close()
	s.cfg.ForgeHTTP = remote.Client()
	s.cfg.ForgeConfigPath = filepath.Join(t.TempDir(), "forge.json")
	data, _ := json.Marshal([]forge.Host{{Name: "office", Provider: "github", APIURL: remote.URL, Token: "only-on-server"}})
	if err := os.WriteFile(s.cfg.ForgeConfigPath, data, 0600); err != nil {
		t.Fatal(err)
	}
	const connection = "forge_link"
	if err := s.Store.SaveForge(ctx, store.ForgeConnection{ID: connection, Host: "office", Repository: "team/reserve"}); err != nil {
		t.Fatal(err)
	}
	addProjectMembers(t, s, project, owner)
	f := store.Feature{ID: "feature_test", ProjectID: project, Brief: 1, Stage: "building", FeatureBrief: store.FeatureBrief{Risk: "local", Owner: "user_maya_example_com"}}
	task := shared.BoardCreate{Kind: "software", ProjectID: project, Title: "Reserve bike", IdempotencyKey: "test"}
	if err := s.Store.SaveFeature(ctx, &f, &task, f.Owner); err != nil {
		t.Fatal(err)
	}
	id := f.WorkIDs[0]
	repo := s.workRepository()
	awaitReview := func(id, attempt string) {
		t.Helper()
		item, err := repo.Work(ctx, project, id)
		if err != nil {
			t.Fatal(err)
		}
		before := item
		item.LatestAttemptID, item.WorkspaceID, item.FileSpace, item.State = attempt, "ws_test", "worktree", "awaiting_review"
		if err := repo.ReplaceWork(ctx, before, item); err != nil {
			t.Fatal(err)
		}
		a := shared.WorkAttempt{ID: item.LatestAttemptID, WorkItemID: id, WorkspaceID: item.WorkspaceID, FileSpace: item.FileSpace, State: item.State}
		b, _ := json.Marshal(a)
		if _, err := repo.DB.ExecContext(ctx, `INSERT INTO work_attempts(id,work_item_id,project_id,workspace_id,delivery_key,metadata) VALUES($1,$2,$3,$4,$5,$6)`, a.ID, id, project, item.WorkspaceID, "test", string(b)); err != nil {
			t.Fatal(err)
		}
	}
	awaitReview(id, "attempt_test")
	post := func(action, extra string, want int) *httptest.ResponseRecorder {
		t.Helper()
		body := fmt.Sprintf(`{"action":%q,"id":%q,"revision":%d,"note":"checked"%s}`, action, f.ID, f.Revision, extra)
		var w *httptest.ResponseRecorder
		if action == "accept" {
			w = humanRequest(t, s, owner, "POST", root+"/features", body)
		} else {
			w = request(t, s, "POST", root+"/features", body)
		}
		checkStatus(t, w, want)
		if want == 200 {
			f = store.Feature{}
			decodeResponse(t, w, &f)
		}
		return w
	}
	policy := func(previous, next string, want int) {
		t.Helper()
		checkStatus(t, request(t, s, "POST", root+"/review-policy", fmt.Sprintf(`{"policy":%q,"previous":%q}`, next, previous)), want)
	}
	const settings = `,"targets":{"":"release/2.4"},"reviews":{"":{"connection_id":"forge_link","number":82}}`
	post("review_settings", settings, 404)
	post("review_settings", `,"targets":{"":"task/work_example"},"reviews":{}`, 400)
	if err := s.Store.SetProjectRepository(ctx, project, connection, true); err != nil {
		t.Fatal(err)
	}
	ownerSettings := func(want int) {
		t.Helper()
		body := fmt.Sprintf(`{"action":"review_settings","id":%q,"revision":%d%s}`, f.ID, f.Revision, settings)
		w := humanRequest(t, s, owner, "POST", root+"/features", body)
		checkStatus(t, w, want)
		if want == 200 {
			f = store.Feature{}
			decodeResponse(t, w, &f)
		}
	}
	ownerSettings(403) // Only administrators may move a target.
	post("review_settings", settings, 200)
	ownerSettings(200) // Owner links are advisory until an administrator confirms them.
	checkStatus(t, humanRequest(t, s, owner, "POST", root+"/review-policy", `{"policy":"ci","previous":""}`), 403)
	policy("", "ci", 400)
	policy("provider", "", 409)
	if mode == "legacy-ci" {
		// Simulate project metadata saved before CI became advisory.
		p, err := s.Store.Project(ctx, project)
		if err != nil {
			t.Fatal(err)
		}
		p.ReviewPolicy = "ci"
		if err := s.Store.SaveProjectMetadata(ctx, p); err != nil {
			t.Fatal(err)
		}
	}
	if mode == "require-ci" || mode == "direct-ci" {
		policy("", "require_ci", 200)
		if mode == "require-ci" {
			post("ready", "", 200)
			post("accept", "", 200)
		}
		decision := func(action string, code string) {
			t.Helper()
			response := request(t, s, "POST", root+"/checkouts/"+id+"/repository", fmt.Sprintf(`{"review":{"action":%q,"attempt":"attempt_test","version":%q}}`, action, version))
			if code == "" {
				checkStatus(t, response, 200)
				return
			}
			checkStatus(t, response, 409)
			if !strings.Contains(response.Body.String(), code) {
				t.Fatal(response.Body)
			}
		}
		decision("approve", "REVIEW_LINKS_UNCONFIRMED")
		post("review_settings", settings, 200)
		ownerSettings(403)
		moved.Store(true)
		decision("approve", "REVIEW_CI_MISMATCH")
		moved.Store(false)
		if mode == "direct-ci" {
			rt.source = ""
			decision("approve", "REVIEW_CI_MISMATCH")
			rt.source = target
			decision("approve", "REVIEW_CI_MISMATCH")
			rt.source = head
		}
		pending.Store(true)
		decision("approve", "REVIEW_CI_REQUIRED")
		pending.Store(false)
		decision("approve", "")
		failed.Store(true)
		decision("integrate", "REVIEW_CI_REQUIRED")
		failed.Store(false)
		if err := s.Store.SetProjectRepository(ctx, project, connection, false); err != nil {
			t.Fatal(err)
		}
		decision("integrate", "REVIEW_CI_REQUIRED")
		if err := s.Store.SetProjectRepository(ctx, project, connection, true); err != nil {
			t.Fatal(err)
		}
		decision("integrate", "")
		return
	}
	post("ready", "", 200)
	post("accept", "", 200)
	endpoint := root + "/checkouts/" + id + "/repository"
	checkStatus(t, request(t, s, "POST", endpoint, `{"review":{"action":"approval-preview","targets":{"":"main"}}}`), 400)
	checkStatus(t, request(t, s, "POST", endpoint, `{"review":{"action":"approval-preview"}}`), 200)
	check := func(action string, want int) {
		t.Helper()
		before := providerCalls.Load()
		checkStatus(t, request(t, s, "POST", endpoint, fmt.Sprintf(`{"review":{"action":%q,"attempt":"attempt_test","version":%q}}`, action, version)), want)
		if providerCalls.Load() != before {
			t.Fatalf("%s contacted the provider", action)
		}
	}
	reviews := func(match string) {
		t.Helper()
		w := humanRequest(t, s, owner, "GET", root+"/features/"+f.ID+"/reviews", "")
		checkStatus(t, w, 200)
		if !strings.Contains(w.Body.String(), `"match":"`+match+`"`) || strings.Contains(w.Body.String(), "only-on-server") {
			t.Fatal(w.Body)
		}
		if match == "matched" && failed.Load() && !strings.Contains(w.Body.String(), `"ci":"failed"`) {
			t.Fatal("failed checks missing from the advisory status", w.Body)
		}
	}
	reviews("matched")
	ownerSettings(200)
	moved.Store(true)
	reviews("target_changed")
	check("approve", 200)
	moved.Store(false)
	failed.Store(true)
	reviews("matched")
	check("approve", 200)
	if mode == "local" {
		check("integrate", 200)
		return
	}
	if err := s.Store.SetProjectRepository(ctx, project, connection, false); err != nil {
		t.Fatal(err)
	}
	reviews("unavailable")
	if mode == "legacy-ci" {
		check("integrate", 200)
		policy("ci", "", 200)
		return
	}
	if err := s.Store.SetProjectRepository(ctx, project, connection, true); err != nil {
		t.Fatal(err)
	}
	policy("", "provider", 200)
	check("approve", 409)
	check("integrate", 409)
	if w := post("provider_integration", "", 409); !strings.Contains(w.Body.String(), "REVIEW_LINKS_UNCONFIRMED") {
		t.Fatal(w.Body)
	}
	post("review_settings", settings, 200)
	post("provider_integration", "", 409)
	merged.Store(true)
	reviews("merged")
	w := post("provider_integration", "", 409)
	if !strings.Contains(w.Body.String(), "PROVIDER_TREE_UNVERIFIED") {
		t.Fatal(w.Body)
	}
	rt.verified = true
	post("provider_integration", "", 200)
	if f.Stage != "integrated" || f.Snapshot.Landed[""] != mergedCommit {
		t.Fatal(f)
	}
	done, err := repo.Work(ctx, project, id)
	if err != nil || done.State != "completed" || done.Approval != nil || done.ProviderIntegration == nil {
		t.Fatal(done, err)
	}
	if rt.lastAction != "approval-preview" {
		t.Fatal("worker received a local merge request", rt.lastAction)
	}
	post("release", "", 200)
	post("verify", "", 200)

	// After reopening, only new work belongs in the next review. Preserve
	// the earlier task's original receipt when recording the next merge.
	original := *done.ProviderIntegration
	post("reopen", "", 200)
	post("task", "", 200)
	follow := f.WorkIDs[1]
	awaitReview(follow, "attempt_follow")
	post("review_settings", strings.Replace(settings, "82", "83", 1), 200)
	post("ready", "", 200)
	if len(f.Snapshot.Versions) != 1 || f.Snapshot.Versions[follow] != version {
		t.Fatal("unexpected follow-up scope", f.Snapshot.Versions)
	}
	post("accept", "", 200)
	post("provider_integration", "", 200)
	post("release", "", 200)
	post("verify", "", 200)
	done, err = repo.Work(ctx, project, id)
	if err != nil || done.ProviderIntegration == nil || *done.ProviderIntegration != original {
		t.Fatal("overwrote original receipt", done, err)
	}
}

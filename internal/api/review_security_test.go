package api

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"agent-workbench/internal/orchestration"
	"agent-workbench/internal/shared"
)

type securityRuntime struct {
	*embeddedRuntime
	calls   atomic.Int32
	current atomic.Value
	started chan struct{}
	resume  chan struct{}
}

func (rt *securityRuntime) BrowseProject(ctx context.Context, _ string, in shared.ProjectBrowseRequest) (int, []byte, error) {
	q := in.Query.Review
	if !in.Valid() || !in.ReadOnly() || q == nil {
		return 400, nil, nil
	}
	review := &shared.WorktreeReview{Version: rt.current.Load().(string), Files: []shared.WorktreeReviewFile{{Path: "main.go", Fingerprint: "fp"}}}
	switch q.Action {
	case "security-scan":
		if q.Version != review.Version {
			return 409, nil, nil
		}
		if rt.calls.Add(1) == 1 {
			close(rt.started)
			select {
			case <-rt.resume:
			case <-ctx.Done():
				return 503, nil, ctx.Err()
			}
		}
		review.Security = &shared.ReviewSecurity{
			Status: "complete", Scanner: "Trivy 1", Base: "same-base",
			Findings: []shared.ReviewFinding{{ID: "credential", Name: "Suspected secret", Severity: "Critical", Change: "New", Rule: "test-rule", Type: "Secret", Path: "main.go", Line: 2}},
		}
	case "approval-preview":
	default:
		return 400, nil, nil
	}
	data, err := json.Marshal(shared.RepositoryView{Review: review})
	return 200, data, err
}

func TestReviewScanSharedAdvisoryAndRevisionBound(t *testing.T) {
	t.Parallel()
	s, rt := setup(t)
	project := domainProject(t, s, "security")
	repo := orchestration.Repository{DB: s.Store.DB}
	item, _, err := repo.CreateWork(t.Context(), shared.WorkItem{ProjectID: project.ID, WorkspaceID: "ws_review", Kind: "software", FileSpace: "worktree", LatestAttemptID: "attempt_review"}, "security")
	if err != nil {
		t.Fatal(err)
	}
	item.State = "awaiting_review"
	data, _ := json.Marshal(item)
	if _, err := repo.DB.ExecContext(t.Context(), "UPDATE work_items SET metadata=$1 WHERE id=$2", string(data), item.ID); err != nil {
		t.Fatal(err)
	}
	a := shared.WorkAttempt{ID: item.LatestAttemptID, WorkItemID: item.ID, WorkspaceID: item.WorkspaceID}
	data, _ = json.Marshal(a)
	if _, err := repo.DB.ExecContext(t.Context(), `INSERT INTO work_attempts(id,work_item_id,project_id,workspace_id,delivery_key,metadata) VALUES($1,$2,$3,$4,$5,$6)`, a.ID, item.ID, project.ID, item.WorkspaceID, "security", string(data)); err != nil {
		t.Fatal(err)
	}
	version := strings.Repeat("a", 64)
	scanner := &securityRuntime{embeddedRuntime: rt, started: make(chan struct{}), resume: make(chan struct{})}
	scanner.current.Store(version)
	s.Runtime = scanner
	checkout := "/v1/projects/" + project.ID + "/checkouts/" + item.ID
	url := checkout + "/security"
	input := fmt.Sprintf(`{"attempt":"attempt_review","version":%q}`, version)
	checkStatus(t, humanRequest(t, s, "stranger@example.com", "POST", url, input), 404)
	checkStatus(t, request(t, s, "POST", url, strings.Replace(input, "attempt_review", "old", 1)), 409)
	checkStatus(t, request(t, s, "POST", url, strings.Replace(input, version, "bad", 1)), 400)
	checkStatus(t, request(t, s, "POST", checkout+"/repository", fmt.Sprintf(`{"review":{"action":"security-scan","version":%q}}`, version)), 400)
	status := func(body string) reviewScanResult {
		t.Helper()
		got := request(t, s, "POST", url, body)
		checkStatus(t, got, 200)
		var out reviewScanResult
		if json.Unmarshal(got.Body.Bytes(), &out) != nil || out.Version != version {
			t.Fatal(got.Body)
		}
		return out
	}
	if got := status(input); got.Status != "running" {
		t.Fatal(got)
	}
	select {
	case <-scanner.started:
	case <-time.After(5 * time.Second):
		t.Fatal("reader did not start")
	}
	refresh := strings.Replace(input, "{", `{"refresh":true,`, 1)
	stale := strings.Replace(input, version, strings.Repeat("b", 64), 1)
	checkStatus(t, request(t, s, "POST", url, stale), 409)
	if got := status(refresh); got.Status != "running" || scanner.calls.Load() != 1 {
		t.Fatal(got)
	}
	// The reviewer can approve while the scan is outstanding.
	approve := fmt.Sprintf(`{"review":{"action":"approve","version":%q,"attempt":"attempt_review"}}`, version)
	checkStatus(t, request(t, s, "POST", checkout+"/repository", approve), 200)
	close(scanner.resume)
	wait := func() {
		t.Helper()
		for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); {
			got := status(input)
			if got.Status == "running" {
				time.Sleep(time.Millisecond)
				continue
			}
			if got.Status != "complete" || len(got.Findings) != 1 || got.Findings[0].ID != "credential" {
				t.Fatal(got)
			}
			return
		}
		t.Fatal("scan did not finish")
	}
	wait()
	wait()
	checkStatus(t, request(t, s, "POST", url, stale), 409)
	if scanner.calls.Load() != 1 {
		t.Fatal("repeated cached scan")
	}
	status(refresh)
	wait()
	if scanner.calls.Load() != 2 {
		t.Fatal("refresh did not rerun scan")
	}
	comment := fmt.Sprintf(`{"action":"comment","attempt":"attempt_review","version":%q,"path":"main.go","finding":"credential","text":"Check this rule."}`, version)
	checkStatus(t, request(t, s, "POST", checkout+"/discussion", strings.Replace(comment, "main.go", "wrong.go", 1)), 409)
	res := request(t, s, "POST", checkout+"/discussion", comment)
	checkStatus(t, res, 200)
	if !strings.Contains(res.Body.String(), `"fingerprint":"fp"`) || !strings.Contains(res.Body.String(), `"finding":"credential"`) {
		t.Fatal(res.Body)
	}
	// A new Critical secret and a nonblocking comment leave approval available.
	checkStatus(t, request(t, s, "POST", checkout+"/repository", approve), 200)
	task := fmt.Sprintf(`{"project_id":%q,"title":"Check rule","kind":"software","idempotency_key":"security_followup","review":{"work":%q,"attempt":"attempt_review","version":%q}}`, project.ID, item.ID, version)
	checkStatus(t, request(t, s, "POST", "/v1/board", task), 201)
	scanner.current.Store(strings.Repeat("b", 64))
	continuation := fmt.Sprintf(`{"project_id":%q,"expected_attempt_id":"attempt_review","expected_version":%q,"instruction":"Review these findings.","idempotency_key":"check_findings"}`, project.ID, version)
	checkStatus(t, request(t, s, "POST", "/v1/work-items/"+item.ID+"/continue", continuation), 409)
	checkStatus(t, request(t, s, "POST", checkout+"/discussion", comment), 409)
	checkStatus(t, request(t, s, "POST", "/v1/board", strings.Replace(task, "security_followup", "another_followup", 1)), 409)
	feedback := fmt.Sprintf(`{"project_id":%q,"accepted":false,"expected_attempt_id":"attempt_review","expected_version":%q,"feedback":"Please check."}`, project.ID, version)
	checkStatus(t, request(t, s, "POST", "/v1/work-items/"+item.ID+"/review", feedback), 409)
	scanner.current.Store(version)
	checkStatus(t, request(t, s, "POST", "/v1/work-items/"+item.ID+"/review", feedback), 200)
}

func TestProjectReviewPriorities(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	p := domainProject(t, s, "priority")
	url := "/v1/projects/" + p.ID + "/review-priorities"
	body := `{"rules":[{"repo":"","path":"src/auth/","priority":4}],"previous":[]}`
	checkStatus(t, humanRequest(t, s, "stranger@example.com", "POST", url, body), 403)
	for _, bad := range []string{strings.Replace(body, "src/auth/", "../bad", 1), strings.Replace(body, "src/auth/", "**/src", 1), strings.Replace(body, `"repo":""`, `"repo":"other"`, 1), strings.Replace(body, "4", "6", 1)} {
		checkStatus(t, request(t, s, "POST", url, bad), 400)
	}
	checkStatus(t, request(t, s, "POST", url, body), 200)
	checkStatus(t, request(t, s, "POST", url, body), 409)
	saved, err := s.Store.Project(t.Context(), p.ID)
	if err != nil || len(saved.ReviewPriorities) != 1 || saved.ReviewPriorities[0].Path != "src/auth/" {
		t.Fatal(saved, err)
	}
	checkStatus(t, request(t, s, "POST", url, `{"previous":[{"repo":"","path":"src/auth/","priority":4}],"rules":[]}`), 200)
	root := `{"repo":"","path":".","priority":4}`
	for _, repos := range [][]shared.ProjectRepository{nil, {{Name: "web"}}, {{Name: "web"}, {Name: "api"}}} {
		p.Repositories = repos
		if err := s.Store.SaveProjectMetadata(t.Context(), p); err != nil {
			t.Fatal(err)
		}
		checkStatus(t, request(t, s, "POST", url, `{"previous":[],"rules":[`+root+","+root+`]}`), 400)
		checkStatus(t, request(t, s, "POST", url, `{"previous":[],"rules":[`+root+`]}`), 200)
		checkStatus(t, request(t, s, "POST", url, `{"previous":[`+root+`],"rules":[]}`), 200)
	}
}

func TestReviewScanKeepsOnlyComparableHistory(t *testing.T) {
	t.Parallel()
	synctest.Test(t, func(t *testing.T) {
		var cache reviewScanCache
		key := reviewScanKey{"project_one", "work_one"}
		scan := func(version, base, scanner, status, change string, refresh bool) shared.ReviewSecurity {
			t.Helper()
			in := shared.ProjectBrowseRequest{Query: shared.RepositoryQuery{Review: &shared.WorktreeReviewRequest{Version: version}}}
			run := func(context.Context, string, shared.ProjectBrowseRequest) shared.ReviewSecurity {
				return shared.ReviewSecurity{Status: status, Scanner: scanner, Base: base, Findings: []shared.ReviewFinding{{ID: "issue", Change: change}}}
			}
			if got := cache.request(key, "attempt", in, refresh, run); got.Status != "running" {
				t.Fatalf("expected scan to start, got %+v", got)
			}
			synctest.Wait()
			return cache.request(key, "attempt", in, false, run)
		}
		scan("v1", "base", "scanner", "complete", "Fixed", false)
		if got := scan("v2", "base", "scanner", "complete", "Existing", false); !got.Findings[0].Returned {
			t.Fatal("missing reintroduced finding", got)
		}
		if got := scan("v2", "base", "scanner", "complete", "Existing", true); !got.Findings[0].Returned {
			t.Fatal("rescan lost the comparison", got)
		}
		scan("v3", "base", "scanner", "complete", "Fixed", false)
		if got := scan("v4", "other", "scanner", "complete", "Existing", false); got.Findings[0].Returned {
			t.Fatal("used another baseline", got)
		}
		scan("v5", "base", "scanner", "complete", "Fixed", false)
		if got := scan("v6", "base", "changed", "complete", "Existing", false); got.Findings[0].Returned {
			t.Fatal("used another scanner", got)
		}
		scan("v7", "base", "scanner", "complete", "Fixed", false)
		if got := scan("v8", "base", "scanner", "partial", "Existing", false); got.Findings[0].Returned {
			t.Fatal("used a partial scan", got)
		}
		time.Sleep(11 * time.Minute)
		item := shared.WorkItem{ProjectID: key.project, ID: key.work, LatestAttemptID: "attempt"}
		if cache.finding(item, "v8", "issue", "") {
			t.Fatal("expired scan still accepts finding comments")
		}
		scan("v8", "base", "scanner", "complete", "Existing", false)
	})
}

type unavailableScanRuntime struct {
	*embeddedRuntime
	status int
	err    error
}

func (r unavailableScanRuntime) BrowseProject(context.Context, string, shared.ProjectBrowseRequest) (int, []byte, error) {
	return r.status, []byte("private controller diagnostic"), r.err
}

func TestReviewScanFailureReasons(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	for _, tc := range []struct {
		status int
		err    error
		want   string
	}{
		{404, nil, "isolated project reader"},
		{409, nil, "verify this revision"},
		{503, nil, "could not finish"},
		{0, context.DeadlineExceeded, "timed out"},
		{200, nil, "verify the scan report"},
	} {
		s.Runtime = unavailableScanRuntime{status: tc.status, err: tc.err}
		got := s.runReviewScan(t.Context(), "project", shared.ProjectBrowseRequest{})
		if got.Status != "unavailable" || len(got.Skipped) != 1 || !strings.Contains(got.Skipped[0], tc.want) || strings.Contains(got.Skipped[0], "private") {
			t.Fatalf("status %d: %+v", tc.status, got)
		}
	}
}

func TestReviewScanMissingReaderDoesNotBlockNextRevision(t *testing.T) {
	t.Parallel()
	key := reviewScanKey{"project", "work"}
	entry := &reviewScan{version: "v1"}
	cache := reviewScanCache{entries: map[reviewScanKey]*reviewScan{key: entry}}
	for _, status := range []string{"running", "complete", "partial", "unavailable"} {
		entry.report.Status = status
		if cache.replacing(key, "v2") != (status != "unavailable") || cache.replacing(key, "v1") {
			t.Fatalf("unexpected revision guard for %s", status)
		}
	}
}

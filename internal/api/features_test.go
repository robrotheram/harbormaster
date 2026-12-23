package api

import (
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
)

type featureRuntime struct {
	*finishReviewRuntime
	mainTarget string
	conflict   bool
}

func (rt *featureRuntime) BrowseProject(ctx context.Context, project string, in shared.ProjectBrowseRequest) (int, []byte, error) {
	if in.Query.Candidate == nil {
		return rt.finishReviewRuntime.BrowseProject(ctx, project, in)
	}
	if rt.conflict {
		return 409, []byte(fmt.Sprintf(`{"code":"WORKTREE_MERGE_CONFLICT","target":%q,"conflicts":["Orders/status.txt","../outside"]}`, rt.mainTarget)), nil
	}
	out := shared.FeatureCandidate{Inputs: map[string]string{}, Versions: map[string]string{}, Repositories: []shared.FeatureTree{{Name: "", Tree: strings.Repeat("c", 40), Target: strings.Repeat("d", 40), Changed: true}}}
	if rt.mainTarget != "" {
		out.Repositories[0].Target = rt.mainTarget
	}
	for _, id := range in.Query.Candidate.WorkIDs {
		out.Inputs[id] = rt.version
		out.Versions[id] = rt.version
		if in.Query.Candidate.Evidence {
			out.Evidence = &shared.FeatureEvidence{Files: []shared.FeatureFile{{
				WorkID: id, WorktreeReviewFile: shared.WorktreeReviewFile{Path: "reserve.go", Status: "M", Fingerprint: rt.version},
			}}}
		}
	}
	if in.Query.Candidate.Source {
		out.Source = []byte("test code")
	}
	data, err := json.Marshal(out)
	return 200, data, err
}

func TestFeatureReviewThroughRelease(t *testing.T) {
	t.Parallel()
	s, base := setup(t)
	project := domainProject(t, s, "test-feature")
	rt := &featureRuntime{finishReviewRuntime: &finishReviewRuntime{embeddedRuntime: base, status: 200, version: strings.Repeat("a", 64)}}
	s.Runtime = rt
	root := "/v1/projects/" + project.ID
	const owner = "maya@example.com"
	const reviewer = "sam@example.com"
	for _, name := range []string{owner, reviewer, "jo@example.com"} {
		checkStatus(t, request(t, s, "POST", root+"/members", fmt.Sprintf(`{"email":%q,"role":"member","revision":0,"action":"invite"}`, name)), 200)
		checkStatus(t, humanRequest(t, s, name, "POST", root+"/accept-invitation", `{"revision":1}`), 200)
	}
	path := root + "/features"
	checkStatus(t, humanRequest(t, s, "other@example.com", "GET", path, ""), 404)
	create := `{"action":"create","idempotency_key":"cancel","brief":{"title":"Cancel once","risk":"critical","example":"Refund once","reviewer":"user_sam_example_com","services":[],"test_services":[],"contracts":["Orders.v1"]}}`
	var feature store.Feature
	w := humanRequest(t, s, owner, "POST", path, create)
	checkStatus(t, w, 201)
	decodeResponse(t, w, &feature)
	checkStatus(t, humanRequest(t, s, owner, "POST", path, create), 200)
	act := func(user, action, note string, code int) {
		t.Helper()
		body := fmt.Sprintf(`{"id":%q,"action":%q,"note":%q,"revision":%d}`, feature.ID, action, note, feature.Revision)
		w := humanRequest(t, s, user, "POST", path, body)
		checkStatus(t, w, code)
		if code == 200 {
			feature = store.Feature{}
			decodeResponse(t, w, &feature)
		}
	}
	act(reviewer, "task", "Work", 403)
	act(owner, "task", "Handle duplicate event", 200)
	if len(feature.WorkIDs) != 1 {
		t.Fatal(feature)
	}
	checkStatus(t, humanRequest(t, s, owner, "POST", path, fmt.Sprintf(`{"action":"task","id":%q,"revision":1,"note":"Duplicate"}`, feature.ID)), 409)
	id := feature.WorkIDs[0]
	repo := s.workRepository()
	item, err := repo.Work(t.Context(), project.ID, id)
	if err != nil {
		t.Fatal(err)
	}
	brief, err := s.featureInstructions(t.Context(), item, "task")
	if err != nil || !strings.Contains(brief, "Refund once") || !strings.Contains(brief, "Orders.v1") {
		t.Fatal(err, brief)
	}
	act(owner, "ready", "Run tests", 409)
	original := item
	item.LatestAttemptID = "attempt_feature"
	item.WorkspaceID = "ws_feature"
	item.FileSpace = "worktree"
	item.State = "awaiting_review"
	if err = repo.ReplaceWork(t.Context(), original, item); err != nil {
		t.Fatal(err)
	}
	a := shared.WorkAttempt{ID: item.LatestAttemptID, WorkItemID: id, WorkspaceID: item.WorkspaceID}
	b, _ := json.Marshal(a)
	if _, err = repo.DB.ExecContext(t.Context(), `INSERT INTO work_attempts(id,work_item_id,project_id,workspace_id,delivery_key,metadata) VALUES($1,$2,$3,$4,$5,$6)`, a.ID, id, project.ID, item.WorkspaceID, "test", string(b)); err != nil {
		t.Fatal(err)
	}
	endpoint := root + "/checkouts/" + id + "/repository"
	review := func(user, action string, code int) {
		t.Helper()
		body := fmt.Sprintf(`{"review":{"action":%q,"version":%q,"attempt":%q}}`, action, rt.version, a.ID)
		checkStatus(t, humanRequest(t, s, user, "POST", endpoint, body), code)
	}
	review(reviewer, "approve", 409)
	act(owner, "ready", "Reset and retry", 200)
	act(owner, "accept", "Looks good", 403)
	act(reviewer, "fail", "Two refunds", 200)
	review(reviewer, "approve", 409)
	act(owner, "ready", "Replay twice", 200)
	rt.version = strings.Repeat("b", 64)
	act(reviewer, "accept", "Wrong candidate", 409)
	act(owner, "ready", "Replay twice", 200)
	if feature.Snapshot.Number != 3 || len(feature.Previous) != 2 || feature.Previous[0].Evidence != nil || feature.Previous[1].Evidence == nil {
		t.Fatal(feature)
	}
	ingress := dashboardIngress(t, s)
	r := httptest.NewRequest("GET", "http://localhost/ui-api"+strings.TrimPrefix(path, "/v1")+"/"+feature.ID+"/source/3", nil)
	response := httptest.NewRecorder()
	ingress.ServeHTTP(response, r)
	if response.Code != 200 || response.Body.String() != "test code" {
		t.Fatal(response.Code, response.Body)
	}
	act(reviewer, "accept", "One refund", 200)
	status := func() featureView {
		w := humanRequest(t, s, owner, "GET", path, "")
		checkStatus(t, w, 200)
		var result struct {
			Items []featureView `json:"items"`
		}
		decodeResponse(t, w, &result)
		if len(result.Items) != 1 || result.Items[0].Revision != feature.Revision || result.Items[0].Stage != "accepted" {
			t.Fatal("checking the candidate must preserve the observation", result.Items)
		}
		return result.Items[0]
	}
	if view := status(); view.Freshness != "" || view.CurrentVersions[id] != rt.version {
		t.Fatal("missing current version", view)
	} else if d := view.FileDelta; d == nil || d.Previous != 2 || len(d.Changed) != 1 || d.Changed[0] != (featurePath{WorkID: id, Path: "reserve.go"}) || len(d.Removed) != 0 {
		t.Fatal("expected changes from the previous saved candidate", d)
	}
	rt.mainTarget = strings.Repeat("e", 40)
	// A cached display result can never authorize a write.
	review(reviewer, "approve", 409)
	if view := status(); view.Freshness != "stale" || len(view.MainChanges) != 1 || view.MainChanges[0].Before != feature.Snapshot.Repositories[0].Target || view.MainChanges[0].After != rt.mainTarget {
		t.Fatal("Main movement should route to retesting", view)
	}
	rt.conflict = true
	s.featureChecks.invalidate(project.ID)
	if view := status(); view.Freshness != "conflict" || len(view.Conflicts) != 1 || view.Conflicts[0] != "Orders/status.txt" || len(view.MainChanges) != 1 || view.MainChanges[0].After != rt.mainTarget {
		t.Fatal("conflict details", view)
	}
	rt.mainTarget, rt.conflict = "", false
	s.featureChecks.invalidate(project.ID)
	review(reviewer, "approve", 200)
	act(owner, "integrated", "Not merged", 409)
	review(reviewer, "integrate", 403)
	review(owner, "integrate", 200)
	if view := status(); view.Freshness != "" || len(view.CurrentVersions) != 0 {
		t.Fatal("completed task was sent back for testing", view)
	}
	act(owner, "integrated", "Rollback tested", 200)
	act(owner, "release", "prod/17", 200)
	act(owner, "verify", "Metrics match", 200)
	if feature.Stage != "verified" {
		t.Fatal(feature.Stage)
	}
}

func TestMatchingFeatureTrees(t *testing.T) {
	t.Parallel()
	before := []shared.FeatureTree{{Name: "Orders", Tree: "combined", Target: "base"}, {Name: "Stock", Tree: "unchanged", Target: "original"}}
	after := []shared.FeatureTree{{Name: "Orders", Tree: "combined", Target: "two"}, {Name: "Stock", Tree: "unchanged", Target: "original"}}
	receipt := func(start, result string) shared.WorktreeApproval {
		return shared.WorktreeApproval{Repositories: []shared.WorktreeRepository{{Name: "Orders", ExpectedHead: start, IntegratedHead: result}}}
	}
	landed := []shared.WorktreeApproval{receipt("one", "two"), receipt("base", "one")}
	if !matchingFeatureTrees(before, after, landed) || matchingFeatureTrees(before, after, landed[:1]) {
		t.Fatal("expected a complete chain of feature merges")
	}
	after[1].Target = "unrelated"
	if matchingFeatureTrees(before, after, landed) {
		t.Fatal("unrelated target accepted")
	}
	after[1].Target = "original"
	after[1].Branch = "develop"
	if matchingFeatureTrees(before, after, landed) {
		t.Fatal("unrelated branch accepted")
	}
	after[1].Branch = ""
	after[0].Tree = "new-code"
	if matchingFeatureTrees(before, after, landed) {
		t.Fatal("changed tree accepted")
	}
}

func TestEightMembersPlanFourFeaturesInParallel(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	w := request(t, s, "POST", "/v1/projects", `{"name":"Shop","idempotency_key":"shop","repositories":[{"name":"Orders"},{"name":"Billing"},{"name":"Stock"},{"name":"Mail"}]}`)
	checkStatus(t, w, 201)
	var project shared.Project
	decodeResponse(t, w, &project)
	root := "/v1/projects/" + project.ID
	emails := []string{"maya@example.com", "jo@example.com", "ali@example.com", "eva@example.com", "sam@example.com", "lena@example.com", "priya@example.com", "noah@example.com"}
	for _, email := range emails {
		checkStatus(t, request(t, s, "POST", root+"/members", fmt.Sprintf(`{"email":%q,"role":"member","revision":0,"action":"invite"}`, email)), 200)
		checkStatus(t, humanRequest(t, s, email, "POST", root+"/accept-invitation", `{"revision":1}`), 200)
	}
	path := root + "/features"
	s.cfg.ProjectTokens = map[string]string{"shop-project-credential": project.ID}
	checkStatus(t, domainRequest(t, s, "shop-project-credential", "GET", path, ""), 404)
	t.Run("concurrent planning", func(t *testing.T) {
		for i, title := range []string{"Cancel order", "Split shipment", "Retry payment", "Resend receipt"} {
			t.Run(title, func(t *testing.T) {
				t.Parallel()
				owner := emails[i]
				tester := "user_" + strings.ReplaceAll(emails[4+i], "@example.com", "_example_com")
				create := fmt.Sprintf(`{"action":"create","idempotency_key":"feature","brief":{"title":%q,"example":"Replay a timeout","services":["Orders"],"test_services":["Billing","Stock","Mail"],"risk":"shared","reviewer":%q,"contracts":["Orders.v1"]}}`, title, tester)
				out := humanRequest(t, s, owner, "POST", path, create)
				checkStatus(t, out, 201)
				var f store.Feature
				decodeResponse(t, out, &f)
				task := fmt.Sprintf(`{"action":"task","id":%q,"revision":1,"note":"Test compatibility","controller":%q}`, f.ID, f.Owner)
				checkStatus(t, humanRequest(t, s, emails[4+i], "POST", path, task), 403)
				checkStatus(t, humanRequest(t, s, owner, "POST", path, task), 200)
				checkStatus(t, humanRequest(t, s, owner, "POST", path, task), 409)
				decision := fmt.Sprintf(`{"action":"decision","id":%q,"revision":2,"note":"Keep Orders.v1 readable"}`, f.ID)
				checkStatus(t, humanRequest(t, s, emails[4+i], "POST", path, decision), 200)
			})
		}
	})
	for _, email := range emails {
		out := humanRequest(t, s, email, "GET", path, "")
		checkStatus(t, out, 200)
		var response struct {
			Items []store.Feature `json:"items"`
		}
		decodeResponse(t, out, &response)
		if len(response.Items) != 4 {
			t.Fatal(email, len(response.Items))
		}
		for _, f := range response.Items {
			if f.Revision != 3 || len(f.WorkIDs) != 1 || f.History[2].Actor != f.Reviewer {
				t.Fatal("lost decision", f)
			}
			item, err := s.workRepository().Work(t.Context(), project.ID, f.WorkIDs[0])
			if err != nil || item.ControllerID != f.Owner || item.LatestAttemptID != "" {
				t.Fatal(item, err)
			}
		}
	}
}

func TestFeaturePinsPublishedDesign(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	project := domainProject(t, s, "design-feature")
	path := "/v1/projects/" + project.ID + "/features"
	rev, err := s.Store.SaveDesignReport(t.Context(), project.ID, 0, "# Orders\nPreserve v1")
	if err != nil {
		t.Fatal(err)
	}
	brief := fmt.Sprintf(`{"title":"Order","example":"Keep v1","services":[],"test_services":[],"contracts":[],"design_revision":%d,"design":"Preserve v1","risk":"local"}`, rev)
	create := `{"action":"create","idempotency_key":"design","brief":` + brief + "}"
	checkStatus(t, request(t, s, "POST", path, strings.Replace(create, "Preserve v1", "Unpublished", 1)), 409)
	w := request(t, s, "POST", path, create)
	checkStatus(t, w, 201)
	var f store.Feature
	decodeResponse(t, w, &f)
	if _, err := s.Store.SaveDesignReport(t.Context(), project.ID, rev, "# Orders\nAdopt v2"); err != nil {
		t.Fatal(err)
	}
	edit := fmt.Sprintf(`{"action":"edit","id":%q,"revision":1,"brief":%s}`, f.ID, brief)
	checkStatus(t, request(t, s, "POST", path, edit), 200)
	checkStatus(t, request(t, s, "POST", path, strings.Replace(create, `"idempotency_key":"design"`, `"idempotency_key":"other"`, 1)), 409)
}

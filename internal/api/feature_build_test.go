package api

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func TestFeatureBuildRequiresEveryTree(t *testing.T) {
	t.Parallel()
	repos := []shared.FeatureTree{{Name: "", Tree: "root"}, {Name: "api", Tree: "one"}, {Name: "web", Tree: "two"}}
	root := store.FeatureBuildService{Tree: "root"}
	api := store.FeatureBuildService{Name: "api", Tree: "one"}
	web := store.FeatureBuildService{Name: "web", Tree: "two"}
	in := featureBuildRequest{Services: []store.FeatureBuildService{web, root, api}}
	if !in.matches(repos) {
		t.Fatal("order of services should not matter")
	}
	for _, services := range [][]store.FeatureBuildService{
		{api, web}, {root, api, api}, {root, web, api, web},
		{root, api, {Name: "other", Tree: web.Tree}},
		{root, api, {Name: web.Name, Tree: api.Tree}},
	} {
		in.Services = services
		if in.matches(repos) {
			t.Fatalf("accepted mismatched build %+v", services)
		}
	}
}

func TestFeatureBuildRegistrationAndLaunch(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, base := setup(t)
	rt := &featureRuntime{finishReviewRuntime: &finishReviewRuntime{embeddedRuntime: base, version: strings.Repeat("a", 64)}}
	s.Runtime = rt
	const admin, member = "sam@example.com", "jo@example.com"
	w := humanRequest(t, s, admin, "POST", "/v1/projects", `{"name":"City bikes","idempotency_key":"bikes"}`)
	checkStatus(t, w, 201)
	var project shared.Project
	decodeResponse(t, w, &project)
	root := "/v1/projects/" + project.ID
	checkStatus(t, request(t, s, "POST", root+"/members", `{"email":"jo@example.com","role":"member","revision":0,"action":"invite"}`), 200)
	checkStatus(t, humanRequest(t, s, member, "POST", root+"/accept-invitation", `{"revision":1}`), 200)

	f := store.Feature{ID: "feature_reserve", ProjectID: project.ID, Brief: 1, Stage: "building", FeatureBrief: store.FeatureBrief{Risk: "local", Owner: "user_sam_example_com"}}
	task := shared.BoardCreate{Kind: "software", ProjectID: project.ID, Title: "Reserve bike", IdempotencyKey: "reserve"}
	if err := s.Store.SaveFeature(ctx, &f, &task, f.Owner); err != nil {
		t.Fatal(err)
	}
	repo := s.workRepository()
	item, err := repo.Work(ctx, project.ID, f.WorkIDs[0])
	if err != nil {
		t.Fatal(err)
	}
	before := item
	item.LatestAttemptID, item.FileSpace, item.State = "attempt_bike", "worktree", "awaiting_review"
	if err := repo.ReplaceWork(ctx, before, item); err != nil {
		t.Fatal(err)
	}
	path := root + "/features/" + f.ID + "/build"
	launch := path + "?candidate=1"
	w = humanRequest(t, s, admin, "POST", root+"/features", fmt.Sprintf(`{"action":"ready","id":%q,"revision":%d,"note":"Try racing riders"}`, f.ID, f.Revision))
	checkStatus(t, w, 200)
	var ready store.Feature
	decodeResponse(t, w, &ready)
	build := featureBuildRequest{
		Revision: ready.Revision, Candidate: ready.Snapshot.Number, AppURL: "https://app.example.test/review/1",
		ExpiresAt: s.now().Add(time.Hour).UTC(),
		Services: []store.FeatureBuildService{{
			Tree: ready.Snapshot.Repositories[0].Tree, Digest: "sha256:" + strings.Repeat("1", 64), URL: "https://api.example.test/",
		}},
	}
	body := func(in featureBuildRequest) string {
		t.Helper()
		data, err := json.Marshal(in)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	s.cfg.ProjectTokens = map[string]string{"bikes-agent": project.ID}
	checkStatus(t, domainRequest(t, s, "bikes-agent", "POST", path, body(build)), 404)
	checkStatus(t, humanRequest(t, s, member, "POST", path, body(build)), 403)
	checkStatus(t, humanRequest(t, s, member, "GET", launch, ""), 409)
	post := func(in featureBuildRequest, status int) {
		t.Helper()
		checkStatus(t, humanRequest(t, s, admin, "POST", path, body(in)), status)
	}
	for _, url := range []string{"", "http://app.test/", "https://user:pw@app.test/", "https://app.test/?token=x", "https://app.test/#private"} {
		bad := build
		bad.AppURL = url
		post(bad, 400)
	}
	bad := build
	bad.Services = []store.FeatureBuildService{build.Services[0]}
	bad.Services[0].URL = "javascript:alert(1)"
	post(bad, 400)
	bad.Services[0].URL, bad.Services[0].Digest = "", "sha256:latest"
	post(bad, 400)
	bad.Services[0].Digest, bad.Services[0].Tree = build.Services[0].Digest, strings.Repeat("b", 40)
	post(bad, 409)
	bad = build
	bad.ExpiresAt = s.now().Add(-time.Minute)
	post(bad, 400)
	bad = build
	bad.Candidate++
	post(bad, 409)
	bad = build
	bad.Revision--
	post(bad, 409)
	rt.mainTarget = strings.Repeat("b", 40)
	post(build, 409)
	rt.mainTarget = ""
	w = humanRequest(t, s, admin, "POST", path, body(build))
	checkStatus(t, w, 200)
	var saved store.Feature
	decodeResponse(t, w, &saved)
	event := saved.History[len(saved.History)-1]
	if saved.Stage != "testing" || saved.Revision != ready.Revision+1 || event.Action != "build" || event.Candidate != 1 || event.Actor != f.Owner {
		t.Fatal("missing audit event or unexpected acceptance", event, saved.Stage)
	}
	build.Revision = saved.Revision
	post(build, 409)
	checkStatus(t, domainRequest(t, s, "bikes-agent", "GET", launch, ""), 404)
	checkStatus(t, humanRequest(t, s, "other@example.com", "GET", launch, ""), 404)
	checkStatus(t, humanRequest(t, s, member, "GET", path+"?candidate=2", ""), 409)
	w = humanRequest(t, s, member, "GET", launch, "")
	checkStatus(t, w, 200)
	var got store.FeatureBuild
	decodeResponse(t, w, &got)
	if got.Actor != f.Owner || !got.At.Equal(event.At) || !got.ExpiresAt.Equal(build.ExpiresAt) || got.AppURL != build.AppURL ||
		len(got.Services) != 1 || got.Services[0] != build.Services[0] || strings.Contains(w.Body.String(), "history") {
		t.Fatal("wrong build handoff", w.Body)
	}
	rt.version = strings.Repeat("f", 64)
	checkStatus(t, humanRequest(t, s, member, "GET", launch, ""), 409)
	rt.version = strings.Repeat("a", 64)
	clock := s.now
	s.now = func() time.Time { return build.ExpiresAt }
	w = request(t, s, "GET", launch, "")
	checkStatus(t, w, 409)
	if !strings.Contains(w.Body.String(), "FEATURE_BUILD_EXPIRED") {
		t.Fatal("expired build returned", w.Body)
	}
	accept := fmt.Sprintf(`{"action":"accept","id":%q,"revision":%d,"note":"Only one rider reserved the bike"}`, f.ID, saved.Revision)
	w = humanRequest(t, s, admin, "POST", root+"/features", accept)
	checkStatus(t, w, 409)
	if !strings.Contains(w.Body.String(), "FEATURE_BUILD_EXPIRED") {
		t.Fatal("expired build accepted", w.Body)
	}
	s.now = clock
	checkStatus(t, humanRequest(t, s, admin, "POST", root+"/features", accept), 200)
	checkStatus(t, humanRequest(t, s, member, "GET", launch, ""), 200)
	build.Revision++
	post(build, 409)
	abandon := fmt.Sprintf(`{"action":"abandon","id":%q,"revision":%d,"note":"Retired"}`, f.ID, build.Revision)
	checkStatus(t, humanRequest(t, s, admin, "POST", root+"/features", abandon), 200)
	checkStatus(t, humanRequest(t, s, member, "GET", launch, ""), 409)
}

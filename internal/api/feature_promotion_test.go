package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func TestPromoteWorkspaceToFeature(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	project := domainProject(t, s, "promote")
	root := "/v1/projects/" + project.ID
	path := root + "/features"
	const owner, other = "maya@example.com", "sam@example.com"
	for _, email := range []string{owner, other} {
		checkStatus(t, request(t, s, "POST", root+"/members", fmt.Sprintf(`{"email":%q,"role":"member","revision":0,"action":"invite"}`, email)), 200)
		checkStatus(t, humanRequest(t, s, email, "POST", root+"/accept-invitation", `{"revision":1}`), 200)
	}
	task := func(user, key string) shared.WorkItem {
		t.Helper()
		create := fmt.Sprintf(`{"project_id":%q,"title":"Shared change","kind":"software","idempotency_key":%q}`, project.ID, key)
		w := humanRequest(t, s, user, "POST", "/v1/board", create)
		checkStatus(t, w, 201)
		var card boardCard
		decodeResponse(t, w, &card)
		return card.Work
	}
	a, b, c, unrelated := task(owner, "a"), task(owner, "b"), task(owner, "c"), task(other, "other")
	repo := s.workRepository()
	before, err := repo.Work(t.Context(), project.ID, a.ID)
	if err != nil {
		t.Fatal(err)
	}
	updated := before
	updated.WorkspaceID, updated.State, updated.LatestAttemptID, updated.FileSpace = "ws_a", "running", "attempt_one", "worktree"
	updated.SpecificationPath = "work-requests/private.md"
	if err := repo.ReplaceWork(t.Context(), before, updated); err != nil {
		t.Fatal(err)
	}
	private, _, err := repo.CreateWork(t.Context(), shared.WorkItem{
		ProjectID: project.ID, WorkspaceID: "ws_private", ControllerID: before.ControllerID, Kind: "software", FileSpace: "worktree",
	}, "unstarted")
	if err != nil {
		t.Fatal(err)
	}
	payload := func(key string, ids ...string) string {
		selection, err := json.Marshal(ids)
		if err != nil {
			t.Fatal(err)
		}
		return fmt.Sprintf(`{"action":"create","idempotency_key":%q,"brief":{"title":"Guest checkout","risk":"local","example":"Order once","services":[],"test_services":[],"contracts":[]},"work_ids":%s}`, key, selection)
	}
	post := func(body string, status int) store.Feature {
		t.Helper()
		w := humanRequest(t, s, owner, "POST", path, body)
		checkStatus(t, w, status)
		var feature store.Feature
		if status < 300 {
			decodeResponse(t, w, &feature)
		}
		return feature
	}
	post(payload("duplicate", a.ID, a.ID), 409)
	post(payload("denied", a.ID, unrelated.ID), 403)
	post(payload("private", a.ID, private.ID), 409)
	post(payload("invalid", ""), 400)
	post(payload("none", []string{}...), 400)
	post(payload("excess", make([]string, 17)...), 409)
	post(strings.Replace(payload("mixed", a.ID), `"work_ids"`, `"work":"another","work_ids"`, 1), 400)
	request := payload("workspace", a.ID, b.ID)
	f := post(request, 201)
	if f.Stage != "building" || !slices.Equal(f.WorkIDs, []string{a.ID, b.ID}) || len(f.History) != 1 || !strings.Contains(f.History[0].Note, a.ID) || !strings.Contains(f.History[0].Note, b.ID) {
		t.Fatal("workspace links not saved", f)
	}
	if retry := post(request, 200); retry.ID != f.ID || retry.Revision != f.Revision {
		t.Fatal("retry changed feature", retry)
	}
	for _, id := range f.WorkIDs {
		got, err := s.Store.WorkFeature(t.Context(), project.ID, id)
		if err != nil || got.ID != f.ID {
			t.Fatal("task is not linked", id, got, err)
		}
	}
	if work, err := repo.Work(t.Context(), project.ID, a.ID); err != nil || work.State != updated.State || work.LatestAttemptID != updated.LatestAttemptID || work.SpecificationPath != updated.SpecificationPath {
		t.Fatal("promotion modified running task", work, err)
	}
	post(fmt.Sprintf(`{"action":"link","id":%q,"revision":1,"work_ids":[%q]}`, f.ID, c.ID), 400)
	post(payload("conflict", c.ID, a.ID), 409)
	if _, err := s.Store.WorkFeature(t.Context(), project.ID, c.ID); !errors.Is(err, store.ErrNotFound) {
		t.Fatal("earlier link should have rolled back", err)
	}
	features, err := s.Store.Features(t.Context(), project.ID)
	if err != nil || len(features) != 1 {
		t.Fatal("unexpected features after rejected requests", features, err)
	}
	body, err := json.Marshal(features)
	if err != nil || strings.Contains(string(body), "private.md") {
		t.Fatal("private data copied to the feature")
	}
}

func TestOverlappingWorkspacePromotions(t *testing.T) {
	t.Parallel()
	s, _ := setup(t)
	project := domainProject(t, s, "parallel-promotion")
	// Each selection starts with a distinct task followed by 15 shared tasks.
	// Losing the race must release the first link as well as the brief.
	ids := make([]string, 17)
	for i := range ids {
		item, _, err := s.workRepository().CreateWork(t.Context(), shared.WorkItem{
			ProjectID: project.ID, WorkspaceID: "ws_build", Kind: "software", FileSpace: "worktree", LatestAttemptID: "attempt_one",
		}, fmt.Sprintf("work-%d", i))
		if err != nil {
			t.Fatal(err)
		}
		ids[i] = item.ID
	}
	var status [2]int
	t.Run("publish", func(t *testing.T) {
		for i := range status {
			t.Run(fmt.Sprintf("tab-%d", i), func(t *testing.T) {
				t.Parallel()
				selection, err := json.Marshal(append([]string{ids[i]}, ids[2:]...))
				if err != nil {
					t.Fatal(err)
				}
				body := fmt.Sprintf(`{"action":"create","idempotency_key":"tab-%d","brief":{"title":"Guest checkout","risk":"local","example":"Order once","services":[],"test_services":[],"contracts":[]},"work_ids":%s}`, i, selection)
				status[i] = request(t, s, "POST", "/v1/projects/"+project.ID+"/features", body).Code
			})
		}
	})
	winner, loser := slices.Index(status[:], 201), slices.Index(status[:], 409)
	if winner < 0 || loser < 0 {
		t.Fatal("expected one success and one conflict", status)
	}
	features, err := s.Store.Features(t.Context(), project.ID)
	if err != nil || len(features) != 1 || !slices.Equal(features[0].WorkIDs, append([]string{ids[winner]}, ids[2:]...)) {
		t.Fatal("expected only the winning feature with all 16 links", features, err)
	}
	if _, err := s.Store.WorkFeature(t.Context(), project.ID, ids[loser]); !errors.Is(err, store.ErrNotFound) {
		t.Fatal("first link from failed feature persisted", err)
	}
}

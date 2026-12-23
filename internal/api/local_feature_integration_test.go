package api

import (
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"testing"

	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
)

func TestDirectFeatureReviewEligibility(t *testing.T) {
	local := store.Feature{FeatureBrief: store.FeatureBrief{Risk: "local"}, Stage: "building"}
	if !local.AllowsDirectReview() {
		t.Fatal("local review should not require a test plan")
	}
	for _, risk := range []string{"shared", "critical", ""} {
		f := local
		f.Risk = risk
		if f.AllowsDirectReview() {
			t.Fatalf("risk %q allowed direct review", risk)
		}
	}
	for _, stage := range []string{"draft", "testing", "changes_requested", "accepted", "integrated", "released", "verified", "abandoned"} {
		f := local
		f.Stage = stage
		if f.AllowsDirectReview() {
			t.Fatalf("stage %q allowed direct review", stage)
		}
	}
	local.Reviewer = "sam"
	if local.AllowsDirectReview() {
		t.Fatal("assigned feature tester was bypassed")
	}
}

func TestLocalFeatureDirectIntegration(t *testing.T) {
	t.Parallel()
	const owner, member = "maya@example.com", "jo@example.com"
	s, rt, project := capacityProject(t, owner, member)
	root := "/v1/projects/" + project
	var f store.Feature
	change := func(user string, in featureChange, want int) {
		t.Helper()
		in.ID, in.Revision = f.ID, f.Revision
		body, err := json.Marshal(in)
		if err != nil {
			t.Fatal(err)
		}
		w := humanRequest(t, s, user, "POST", root+"/features", string(body))
		checkStatus(t, w, want)
		if want < 300 {
			f = store.Feature{}
			decodeResponse(t, w, &f)
		}
	}
	start := func(name string) shared.WorkItem {
		t.Helper()
		a := planCapacityTask(t, s, project, owner, name)(202)
		item := waitWorkReview(t, s, project, a.WorkItemID)
		if err := os.WriteFile(filepath.Join(rt.projectDir, "worktrees", item.ID, name+".txt"), []byte(name), 0600); err != nil {
			t.Fatal(err)
		}
		return item
	}
	integrate := func(item shared.WorkItem) {
		t.Helper()
		path := root + "/checkouts/" + item.ID + "/repository"
		w := humanRequest(t, s, owner, "POST", path, `{"review":{"action":"approval-preview"}}`)
		checkStatus(t, w, 200)
		var preview shared.RepositoryView
		decodeResponse(t, w, &preview)
		if preview.Review == nil || !preview.Review.Uncommitted {
			t.Fatal("expected pending changes")
		}
		for _, action := range []string{"approve", "integrate"} {
			body := fmt.Sprintf(`{"review":{"action":%q,"attempt":%q,"version":%q}}`, action, item.LatestAttemptID, preview.Review.Version)
			checkStatus(t, humanRequest(t, s, owner, "POST", path, body), 200)
		}
	}

	first := start("first")
	brief := store.FeatureBrief{Title: "Local update", Risk: "local", Example: "Read the file", Services: []string{}, TestServices: []string{}, Contracts: []string{}}
	change(owner, featureChange{Action: "create", Key: "local", Brief: &brief, WorkIDs: []string{first.ID}}, 201)
	confirm := featureChange{Action: "integrated", Note: "Merged the changes"}
	change(owner, confirm, 409)
	integrate(first)
	change(member, confirm, 403)
	change(owner, featureChange{Action: "integrated"}, 409)
	repo := s.workRepository()
	saved, err := repo.Work(t.Context(), project, first.ID)
	if err != nil || saved.Approval == nil {
		t.Fatal(saved, err)
	}
	stale := saved
	stale.LatestAttemptID = "attempt_other"
	if err := repo.ReplaceWork(t.Context(), saved, stale); err != nil {
		t.Fatal(err)
	}
	change(owner, confirm, 409)
	if err := repo.ReplaceWork(t.Context(), stale, saved); err != nil {
		t.Fatal(err)
	}
	change(owner, confirm, 200)
	if f.Stage != "integrated" || f.Snapshot != nil || len(f.History) != 2 || f.History[1].Candidate != 0 ||
		!maps.Equal(f.IntegratedAttempts, map[string]string{first.ID: first.LatestAttemptID}) {
		t.Fatal("expected only the confirmed delivery", f)
	}

	// A later attempt with its own valid receipt cannot replace the delivery
	// the owner confirmed, even if it is also marked as completed.
	other, approval := stale, *saved.Approval
	approval.Attempt = other.LatestAttemptID
	other.Approval = &approval
	for _, step := range []string{"release", "verify"} {
		if err := repo.ReplaceWork(t.Context(), saved, other); err != nil {
			t.Fatal(err)
		}
		action := featureChange{Action: step, Note: "Release 1"}
		change(owner, action, 409)
		if err := repo.ReplaceWork(t.Context(), other, saved); err != nil {
			t.Fatal(err)
		}
		change(owner, action, 200)
	}
	change(owner, featureChange{Action: "reopen", Note: "Follow-up"}, 200)
	if f.IntegratedAttempts != nil {
		t.Fatal("reopened feature retained its earlier delivery", f)
	}

	// A revised brief supersedes an optional test. Keep that candidate in
	// history and confirm only the current set of completed tasks.
	second := start("second")
	change(owner, featureChange{Action: "link", Work: second.ID}, 200)
	change(owner, confirm, 409)
	change(owner, featureChange{Action: "ready", Note: "Read both files"}, 200)
	change(owner, confirm, 409)
	brief.Example = "Read both files in order"
	change(owner, featureChange{Action: "edit", Brief: &brief}, 200)
	integrate(second)
	change(owner, confirm, 200)
	if f.Snapshot != nil || len(f.Previous) != 1 || f.Previous[0].TestPlan != "Read both files" ||
		f.History[len(f.History)-1].Candidate != 0 ||
		!maps.Equal(f.IntegratedAttempts, map[string]string{first.ID: first.LatestAttemptID, second.ID: second.LatestAttemptID}) {
		t.Fatal("expected earlier test and current delivery to stay separate", f)
	}
}

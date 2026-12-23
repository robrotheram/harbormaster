package workspace

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"agent-workbench/internal/shared"
)

// Exercise two different target branches without changing the shared checkout.
// The fixture advances Main after the release branch forks so an accidental
// merge of unrelated Main history is detectable.
func TestFeatureTargetBranchIntegration(t *testing.T) {
	t.Parallel()
	project, repos, _ := reviewCheckout(t)
	root, err := os.OpenRoot(project)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	manager := Manager{project: root, cfg: Config{Repositories: repos}}
	targets := map[string]string{"web": "develop", "research": "release/2.4"}
	for name, branch := range targets {
		dir := filepath.Join(project, "main", name)
		gitValue(t, dir, "branch", branch)
		writeReviewFile(t, dir, "next.txt", "next version")
		gitValue(t, dir, "add", "next.txt")
		gitValue(t, dir, "commit", "-m", "Main only")
	}
	const id = "work_targets"
	checkout, err := manager.checkoutWithTargets(t.Context(), id, true, targets)
	if err != nil {
		t.Fatal(err)
	}
	defer checkout.Close()
	for repo := range targets {
		if _, err := checkout.Stat(repo + "/next.txt"); !os.IsNotExist(err) {
			t.Fatal("task started on wrong branch", repo)
		}
		writeReviewFile(t, checkout.Name(), repo+"/fix.txt", "fix")
	}
	preview := func() shared.WorktreeReview {
		return runThreadReview(t, project, repos, id, shared.WorktreeReviewRequest{Action: "approval-preview", Targets: targets}, 200)
	}
	original := preview()
	if len(original.Files) != 2 || len(original.Repositories) != 3 {
		t.Fatal(original)
	}
	// Renaming the destination at the very same commit requires a new decision.
	web := filepath.Join(project, "main", "web")
	gitValue(t, web, "branch", "qa", "develop")
	targets["web"] = "qa"
	if preview().Version == original.Version {
		t.Fatal("version ignored branch name")
	}
	merge := func(version string, want int) shared.WorktreeReview {
		return runThreadReview(t, project, repos, id, shared.WorktreeReviewRequest{Action: "approve", Attempt: "attempt_a", Version: version, Targets: targets}, want)
	}
	merge(original.Version, 409)
	targets["web"] = "develop"
	// Another worktree owns this target. Neither service may advance.
	other := filepath.Join(t.TempDir(), "other")
	gitValue(t, web, "worktree", "add", other, "develop")
	merge(original.Version, 409)
	gitValue(t, web, "worktree", "remove", other)
	if preview().Version != original.Version {
		t.Fatal("partial publication before preflight")
	}
	landed := merge(original.Version, 200)
	for _, row := range landed.Repositories {
		if row.Name == "" {
			continue
		}
		if row.Branch != targets[row.Name] || row.ExpectedHead == "" || row.IntegratedHead == "" || row.Pending {
			t.Fatal(row)
		}
		dir := filepath.Join(project, "main", row.Name)
		if gitValue(t, dir, "show", row.Branch+":fix.txt") != "fix" || gitValue(t, dir, "ls-tree", "--name-only", row.Branch) != "fix.txt" || gitValue(t, dir, "ls-tree", "--name-only", "HEAD") != "next.txt" || gitValue(t, dir, "status", "--porcelain") != "" {
			t.Fatal("incorrect integration", row.Name)
		}
	}
	if got := preview(); got.CommitsAhead != 0 || got.Uncommitted || len(got.Files) != 0 {
		t.Fatal(got)
	}
	// A task already delivered to a non-current branch has no commits to
	// discard, even though the shared checkout does not contain them.
	discard := runThreadReview(t, project, repos, id, shared.WorktreeReviewRequest{Action: "discard-preview", Targets: targets}, 200)
	if discard.CommitsAhead != 0 || len(discard.Files) != 0 {
		t.Fatal(discard)
	}
}

func TestReviewDetectsLiveCheckoutSwitch(t *testing.T) {
	t.Parallel()
	project, _, _ := reviewCheckout(t)
	dir := filepath.Join(project, "main", "web")
	err := withReviewSession(t.Context(), false, func(ctx context.Context) {
		g := reviewGit{ctx: ctx, dir: dir}
		ref, err := g.value("symbolic-ref", "HEAD")
		if err != nil {
			t.Fatal(err)
		}
		p := approvalRepository{main: g, targetRef: ref, target: gitValue(t, dir, "rev-parse", "HEAD")}
		if err := p.checkTarget(); err != nil {
			t.Fatal(err)
		}
		gitValue(t, dir, "switch", "-c", "new-target")
		if err := p.checkTarget(); !errors.Is(err, errReviewChanged) {
			t.Fatal("missed a branch switch at an unchanged commit", err)
		}
	})
	if err != nil {
		t.Fatal(err)
	}
}

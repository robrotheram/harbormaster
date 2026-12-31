package orchestration

import (
	"agent-workbench/internal/shared"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type workLifecycle struct{}

func (workLifecycle) Refresh(context.Context, *shared.Workspace) error { return nil }
func (workLifecycle) Start(context.Context, *shared.Workspace) error   { return nil }

func (workLifecycle) StartForDispatch(context.Context, *shared.Workspace, bool) (bool, error) {
	return true, nil
}

type checkoutTargetAgent struct {
	Profile string            `json:"work_kind"`
	WorkID  string            `json:"work_item_id"`
	Targets map[string]string `json:"checkout_targets"`
}

func (a *checkoutTargetAgent) Agent(_ context.Context, ws, method, path string, body []byte) (int, []byte, error) {
	if method != "POST" || path != "/v1/tasks/from-file" {
		return 0, nil, fmt.Errorf("unexpected dispatch %s %s", method, path)
	}
	if err := json.Unmarshal(body, a); err != nil {
		return 0, nil, err
	}
	reply, err := json.Marshal(shared.Task{ID: "task_one", WorkspaceID: ws, State: "running"})
	return 202, reply, err
}

func TestWorkDispatchUsesAttemptCheckoutTargets(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	repo := newRepo(t, filepath.Join(t.TempDir(), "work.db"))
	item, _, err := repo.CreateWork(ctx, shared.WorkItem{
		ProjectID: "project_a", WorkspaceID: "ws_a", Kind: "software", Profile: shared.WorkKindDataScience, CreatedAt: time.Now(),
		SpecificationPath: "work.md", SpecificationDigest: strings.Repeat("a", 64),
	}, "create")
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"availability-api": "release/2.4", "rider-web": "develop"}
	configured := maps.Clone(want)
	repo.CheckoutTargets = func(_ context.Context, tx *sql.Tx, project, work string) (map[string]string, error) {
		if tx == nil || project != item.ProjectID || work != item.ID {
			t.Fatal("feature lookup outside the work transaction", project, work)
		}
		return maps.Clone(configured), nil
	}
	attempt, err := repo.RunWork(ctx, item.ProjectID, item.ID, "run", time.Now())
	if err != nil || !maps.Equal(attempt.CheckoutTargets, want) {
		t.Fatal("missing checkout targets at start", attempt.CheckoutTargets, err)
	}
	configured["availability-api"] = "main"
	delete(configured, "rider-web")
	stored, err := repo.Attempt(ctx, item.ProjectID, item.ID, attempt.ID)
	if err != nil || !maps.Equal(stored.CheckoutTargets, want) {
		t.Fatal("attempt lost checkout targets", stored.CheckoutTargets, err)
	}
	agent := &checkoutTargetAgent{}
	scheduler := Scheduler{
		Workspaces: &recoveringWorkspaces{workspace: shared.Workspace{ID: item.WorkspaceID, ProjectID: item.ProjectID, ProjectWorktrees: true}},
		Lifecycle:  workLifecycle{}, Agent: agent, Now: time.Now, Lock: func(...string) func() { return func() {} },
	}
	if err := repo.TickWork(ctx, &scheduler); err != nil || agent.WorkID != item.ID || agent.Profile != shared.WorkKindDataScience || !maps.Equal(agent.Targets, want) {
		t.Fatal("dispatch changed checkout targets", agent, err)
	}
}

type workAgent struct {
	resumeTaskID      string
	expectedWorkID    string
	selections        []string
	lost              bool
	completedOnReplay bool
	keys              []string
	failArtifacts     bool
	cancelled         bool
}

func (a *workAgent) Agent(_ context.Context, ws, method, path string, b []byte) (int, []byte, error) {
	if path == "/v1/tasks/from-file" {
		var in map[string]string
		json.Unmarshal(b, &in)
		a.resumeTaskID = in["resume_task_id"]
		if in["work_item_id"] != a.expectedWorkID {
			return 400, nil, nil
		}
		if model, present := in["model"]; present && model == "" {
			return 400, []byte(`{"code":"INVALID_REQUEST"}`), nil
		}
		if in["specification_digest"] != strings.Repeat("a", 64) {
			return 400, nil, nil
		}
		a.keys = append(a.keys, in["idempotency_key"])
		a.selections = append(a.selections, in["provider"]+":"+in["model"])
		if !a.lost {
			a.lost = true
			return 0, nil, errors.New("lost acknowledgement")
		}
		if a.completedOnReplay && len(a.keys) == 2 {
			b, _ = json.Marshal(shared.Task{ID: "task_one", WorkspaceID: ws, State: "succeeded"})
			return 200, b, nil
		}
		b, _ = json.Marshal(shared.Task{ID: "task_one", WorkspaceID: ws, State: "running"})
		return 202, b, nil
	}
	if strings.HasSuffix(path, "/cancel") {
		var request struct {
			Key string `json:"idempotency_key"`
		}
		if method != "POST" || json.Unmarshal(b, &request) != nil || !shared.ValidKey(request.Key) {
			return 400, []byte(`{"code":"INVALID_REQUEST"}`), nil
		}
		a.cancelled = true
		return 200, []byte(`{}`), nil
	}
	artifactPath := "/v1/artifacts"
	if a.expectedWorkID != "" {
		artifactPath = "/v1/worktrees/" + a.expectedWorkID + "/artifacts"
	}
	if path == artifactPath {
		if method == "POST" {
			var publication map[string]string
			json.Unmarshal(b, &publication)
			if publication["source_path"] != "result.md" || !strings.HasPrefix(publication["idempotency_key"], "work:attempt_") {
				return 400, nil, nil
			}
			if a.failArtifacts {
				return 503, nil, nil
			}
			return 201, []byte(`{"id":"artifact_one"}`), nil
		}
		return 500, nil, errors.New("global artifact enumeration forbidden")
	}
	state := "succeeded"
	if a.cancelled {
		state = "cancelled"
	}
	b, _ = json.Marshal(shared.Task{ID: "task_one", WorkspaceID: ws, State: state})
	return 200, b, nil
}
func TestWorkExecutionRecoveryReviewAndRetry(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "work.db")
	repo := newRepo(t, path)
	item, _, err := repo.CreateWork(ctx, shared.WorkItem{Provider: "claude", Model: "chosen-model", ProjectID: "project_a", WorkspaceID: "ws_a", ArtifactPaths: []string{"result.md"}, SpecificationPath: "work.json", SpecificationDigest: strings.Repeat("a", 64), Kind: "research", CreatedAt: time.Now()}, "create")
	if err != nil {
		t.Fatal(err)
	}
	first, err := repo.RunWork(ctx, item.ProjectID, item.ID, "run", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	duplicate, err := repo.RunWork(ctx, item.ProjectID, item.ID, "run", time.Now())
	if err != nil || duplicate.ID != first.ID {
		t.Fatal("delivery duplicated", err)
	}
	if _, err = repo.RunWork(ctx, item.ProjectID, item.ID, "parallel", time.Now()); !errors.Is(err, ErrConflict) {
		t.Fatal("parallel writer admitted", err)
	}
	if _, err = repo.Attempts(ctx, "project_b", item.ID); err != sql.ErrNoRows {
		t.Fatal("foreign attempts exposed", err)
	}
	agent := &workAgent{expectedWorkID: item.ID, completedOnReplay: true}
	ws := &recoveringWorkspaces{workspace: shared.Workspace{ID: "ws_a", ProjectID: "project_a", ProjectWorktrees: true}}
	scheduler := Scheduler{Cursor: &Cursor{}, Repository: repo, Workspaces: ws, Lifecycle: workLifecycle{}, Agent: agent, Now: time.Now, Lock: func(...string) func() { return func() {} }}
	if err = scheduler.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	repo.DB.Close()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	repo.DB = db
	scheduler.Repository = repo
	if err = scheduler.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	replayed, err := repo.Attempt(ctx, item.ProjectID, item.ID, first.ID)
	if err != nil || replayed.State != "running" || replayed.TaskID != "task_one" {
		t.Fatal("released a replayed receipt before artifact publication", replayed, err)
	}
	if err = scheduler.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	for _, selection := range agent.selections {
		if selection != "claude:chosen-model" {
			t.Fatal("selection lost during dispatch", selection)
		}
	}
	if len(agent.keys) != 2 || agent.keys[0] != agent.keys[1] {
		t.Fatal("recovery changed acceptance key", agent.keys)
	}
	stored, err := repo.Work(ctx, item.ProjectID, item.ID)
	if err != nil || stored.State != "awaiting_review" || stored.FileSpace != "worktree" {
		t.Fatal(stored, err)
	}
	attempts, err := repo.Attempts(ctx, item.ProjectID, item.ID)
	if err != nil || len(attempts) != 1 || len(attempts[0].Artifacts) != 1 || !strings.Contains(attempts[0].Artifacts[0].ContentURL, first.WorkItemID) {
		t.Fatal(attempts, err)
	}
	if _, err = repo.ReviewRevisionBy(ctx, item.ProjectID, item.ID, "changes_requested", first.ID, "", "Check the output", time.Now()); err != nil {
		t.Fatal(err)
	}
	attempts, err = repo.Attempts(ctx, item.ProjectID, item.ID)
	if err != nil || len(attempts) != 1 || attempts[0].ReviewState != "changes_requested" {
		t.Fatal("review decision not persisted on attempt", attempts, err)
	}
	retry, err := repo.RunWork(ctx, item.ProjectID, item.ID, "intentional-retry", time.Now())
	if err != nil || retry.ID == first.ID || retry.FileSpace != "worktree" {
		t.Fatal(retry, err)
	}
	for i := 0; i < 2; i++ {
		if i == 1 {
			agent.failArtifacts = true
		}
		if err = scheduler.Tick(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = repo.ReviewRevisionBy(ctx, item.ProjectID, item.ID, "accepted", retry.ID, "", "", time.Now()); !errors.Is(err, ErrConflict) {
		t.Fatal("failed publication accepted", err)
	}
	agent.failArtifacts = false
	third, err := repo.RunWork(ctx, item.ProjectID, item.ID, "third", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if err = scheduler.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err = repo.CancelWork(ctx, item.ProjectID, item.ID, time.Now()); err != nil {
		t.Fatal(err)
	}
	if err = scheduler.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	attempts, err = repo.Attempts(ctx, item.ProjectID, item.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, a := range attempts {
		if a.ID == third.ID && a.State != "cancelled" {
			t.Fatal(a)
		}
	}
	// A continuation dispatches its own immutable model choice while earlier
	// attempts retain the model used for their original execution.
	changed, err := repo.ContinueWork(ctx, item.ProjectID, item.ID, "switch-model", WorkRevision{ExpectedAttemptID: third.ID, Path: "followup.md", Digest: strings.Repeat("a", 64), Selection: &shared.AgentModel{Provider: "codex", Model: "next-model"}}, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	agent.cancelled = false
	if err = scheduler.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	if got := agent.selections[len(agent.selections)-1]; got != "codex:next-model" {
		t.Fatal("followup model not dispatched", got)
	}
	attempts, err = repo.Attempts(ctx, item.ProjectID, item.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, a := range attempts {
		if a.ID != changed.ID && (a.Provider != "claude" || a.Model != "chosen-model") {
			t.Fatal("prior model history rewritten", a)
		}
	}

}

func TestAttemptStorageFailureIsNotReportedAsStateConflict(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	repo := newRepo(t, filepath.Join(t.TempDir(), "storage-failure.db"))
	item, _, err := repo.CreateWork(ctx, shared.WorkItem{ProjectID: "project", WorkspaceID: "workspace", SpecificationPath: "work.md", SpecificationDigest: strings.Repeat("a", 64), Kind: "research", CreatedAt: time.Now()}, "create")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = repo.DB.Exec(`CREATE TRIGGER fail_attempt BEFORE INSERT ON work_attempts BEGIN SELECT RAISE(ABORT,'synthetic storage failure'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err = repo.RunWork(ctx, item.ProjectID, item.ID, "attempt", time.Now()); err == nil || errors.Is(err, ErrConflict) {
		t.Fatal("storage failure misclassified", err)
	}
	stored, err := repo.Work(ctx, item.ProjectID, item.ID)
	if err != nil || stored.State != "draft" || stored.LatestAttemptID != "" {
		t.Fatal("failed transaction changed work", stored, err)
	}
}

type retryRejectedWorkAgent struct {
	workAgent
	status     int
	rejected   bool
	deliveries []string
}

func (a *retryRejectedWorkAgent) Agent(ctx context.Context, workspace, method, path string, body []byte) (int, []byte, error) {
	if path == "/v1/tasks/from-file" {
		var request map[string]string
		if err := json.Unmarshal(body, &request); err != nil {
			return 0, nil, err
		}
		a.deliveries = append(a.deliveries, request["idempotency_key"])
		if a.lost && !a.rejected {
			a.rejected = true
			return a.status, []byte(`{"code":"WORKSPACE_BUSY"}`), nil
		}
	}
	return a.workAgent.Agent(ctx, workspace, method, path, body)
}
func TestUncertainDispatchCancellationSurvivesRetryableRejection(t *testing.T) {
	t.Parallel()
	for _, status := range []int{409, 429} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			ctx := context.Background()
			repo := newRepo(t, filepath.Join(t.TempDir(), "cancel-recovery.db"))
			item, _, err := repo.CreateWork(ctx, shared.WorkItem{ProjectID: "project_a", WorkspaceID: "ws_a", SpecificationPath: "work.md", SpecificationDigest: strings.Repeat("a", 64), Kind: "software", CreatedAt: time.Now()}, "create")
			if err != nil {
				t.Fatal(err)
			}
			attempt, err := repo.RunWork(ctx, item.ProjectID, item.ID, "run", time.Now())
			if err != nil {
				t.Fatal(err)
			}
			agent := &retryRejectedWorkAgent{status: status}
			scheduler := Scheduler{Repository: repo, Cursor: &Cursor{}, Workspaces: &recoveringWorkspaces{workspace: shared.Workspace{ID: item.WorkspaceID, ProjectID: item.ProjectID}}, Lifecycle: workLifecycle{}, Agent: agent, Now: time.Now, Lock: func(...string) func() { return func() {} }}
			// The engine durably accepts work but its acknowledgement is lost.
			if err = scheduler.Tick(ctx); err != nil {
				t.Fatal(err)
			}
			if _, err = repo.CancelWork(ctx, item.ProjectID, item.ID, time.Now()); err != nil {
				t.Fatal(err)
			}
			// A retryable rejection cannot turn the cancellation into normal queued work.
			if err = scheduler.Tick(ctx); err != nil {
				t.Fatal(err)
			}
			attempts, err := repo.Attempts(ctx, item.ProjectID, item.ID)
			if err != nil || len(attempts) != 1 || attempts[0].State != "cancel_requested" {
				t.Fatalf("cancellation lost after HTTP %d: %+v %v", status, attempts, err)
			}
			// Receipt recovery returns the original task, which must then be cancelled.
			for i := 0; i < 2; i++ {
				if err = scheduler.Tick(ctx); err != nil {
					t.Fatal(err)
				}
			}
			attempts, err = repo.Attempts(ctx, item.ProjectID, item.ID)
			if err != nil || len(attempts) != 1 || attempts[0].ID != attempt.ID || attempts[0].State != "cancelled" || !agent.cancelled {
				t.Fatalf("recovered task not cancelled: %+v %v", attempts, err)
			}
			if len(agent.deliveries) != 3 {
				t.Fatal("unexpected dispatch deliveries", agent.deliveries)
			}
			for _, key := range agent.deliveries {
				if key != "work:"+attempt.ID {
					t.Fatal("recovery changed acceptance identity", key)
				}
			}
		})
	}
}

type rejectedCancelAgent struct {
	workAgent
	cancels []string
	state   string
}

func (a *rejectedCancelAgent) Agent(ctx context.Context, ws, method, path string, body []byte) (int, []byte, error) {
	switch path {
	case "/v1/tasks/task_one/cancel":
		var request map[string]string
		if err := json.Unmarshal(body, &request); err != nil {
			return 0, nil, err
		}
		a.cancels = append(a.cancels, request["idempotency_key"])
		return 409, nil, nil
	case "/v1/tasks/task_one":
		reply, _ := json.Marshal(shared.Task{ID: "task_one", WorkspaceID: ws, State: a.state})
		return 200, reply, nil
	}
	return a.workAgent.Agent(ctx, ws, method, path, body)
}

func TestRejectedCancellationStillObservesWorkerCompletion(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	repo := newRepo(t, filepath.Join(t.TempDir(), "cancel.db"))
	item, _, err := repo.CreateWork(ctx, shared.WorkItem{ProjectID: "project_a", WorkspaceID: "ws_a", SpecificationPath: "work.md", SpecificationDigest: strings.Repeat("a", 64), Kind: "software", CreatedAt: time.Now()}, "create")
	if err != nil {
		t.Fatal(err)
	}
	attempt, err := repo.RunWork(ctx, item.ProjectID, item.ID, "run", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	agent := &rejectedCancelAgent{workAgent: workAgent{lost: true}, state: "running"}
	scheduler := Scheduler{Repository: repo, Cursor: &Cursor{}, Workspaces: &recoveringWorkspaces{workspace: shared.Workspace{ID: item.WorkspaceID, ProjectID: item.ProjectID}}, Lifecycle: workLifecycle{}, Agent: agent, Now: time.Now, Lock: func(...string) func() { return func() {} }}
	if err = scheduler.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err = repo.CancelWork(ctx, item.ProjectID, item.ID, time.Now()); err != nil {
		t.Fatal(err)
	}
	for _, step := range []struct{ worker, want string }{{"running", "cancel_requested"}, {"succeeded", "cancelled"}, {"succeeded", "cancelled"}} {
		agent.state = step.worker
		if err = scheduler.Tick(ctx); err != nil {
			t.Fatal(err)
		}
		got, err := repo.Attempt(ctx, item.ProjectID, item.ID, attempt.ID)
		if err != nil || got.State != step.want {
			t.Fatalf("worker %s: got %s, want %s: %v", step.worker, got.State, step.want, err)
		}
	}
	if len(agent.cancels) != 2 || !shared.ValidKey(agent.cancels[0]) || agent.cancels[0] != agent.cancels[1] || agent.cancels[0] == agent.keys[0] {
		t.Fatalf("expected a stable, distinct cancellation key until completion: %q", agent.cancels)
	}
	if got, err := repo.Work(ctx, item.ProjectID, item.ID); err != nil || got.State != "cancelled" {
		t.Fatalf("work still active: %s, %v", got.State, err)
	}
}

func TestDefaultModelDispatchRemainsCompatibleWithInstalledWorkers(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	repo := newRepo(t, filepath.Join(t.TempDir(), "default-model.db"))
	item, _, err := repo.CreateWork(ctx, shared.WorkItem{ProjectID: "project_a", WorkspaceID: "ws_a", SpecificationPath: "work.md", SpecificationDigest: strings.Repeat("a", 64), Kind: "software", CreatedAt: time.Now()}, "create")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = repo.RunWork(ctx, item.ProjectID, item.ID, "start", time.Now()); err != nil {
		t.Fatal(err)
	}
	// This agent rejects an empty model field, like the installed guest version.
	agent := &workAgent{lost: true}
	scheduler := Scheduler{Repository: repo, Cursor: &Cursor{}, Workspaces: &recoveringWorkspaces{workspace: shared.Workspace{ID: item.WorkspaceID, ProjectID: item.ProjectID}}, Lifecycle: workLifecycle{}, Agent: agent, Now: time.Now, Lock: func(...string) func() { return func() {} }}
	for i := 0; i < 2; i++ {
		if err = scheduler.Tick(ctx); err != nil {
			t.Fatal(err)
		}
	}
	got, err := repo.Work(ctx, item.ProjectID, item.ID)
	if err != nil || got.State != "awaiting_review" {
		t.Fatal("default worker execution failed", got, err)
	}
	if len(agent.selections) != 1 || agent.selections[0] != ":" {
		t.Fatal("default model changed", agent.selections)
	}
}

func TestTickAttemptNotifiesAfterAssignmentAndDurableCompletion(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	repo := newRepo(t, filepath.Join(t.TempDir(), "target.db"))
	create := func(worker string) shared.WorkAttempt {
		t.Helper()
		item, _, err := repo.CreateWork(ctx, shared.WorkItem{
			ProjectID: "project", WorkspaceID: worker, Kind: "software", CreatedAt: time.Now(),
			SpecificationPath: "work.md", SpecificationDigest: strings.Repeat("a", 64),
		}, "create-"+worker)
		if err != nil {
			t.Fatal(err)
		}
		a, err := repo.RunWork(ctx, item.ProjectID, item.ID, "send", time.Now())
		if err != nil {
			t.Fatal(err)
		}
		return a
	}
	target, other := create("ws_one"), create("ws_two")
	agent := &workAgent{expectedWorkID: target.WorkItemID, lost: true}
	workspace := shared.Workspace{ID: target.WorkspaceID, ProjectID: "project", ProjectAgent: true, AgentOwner: "alice", ProjectWorktrees: true}
	locks := &shared.WorkspaceLocks{}
	var notifications []shared.WorkAttempt
	archiveFailure := errors.New("archive pending")
	s := Scheduler{
		Workspaces: &recoveringWorkspaces{workspace: workspace},
		Agent:      agent, Lifecycle: workLifecycle{}, Now: time.Now, Lock: locks.Lock,
		ArchiveAttempt: func(context.Context, string, shared.WorkAttempt) error { return archiveFailure },
		AttemptChanged: func(id string) {
			if id != target.ID {
				t.Fatal("unrelated attempt notified", id)
			}
			a, err := repo.Attempt(ctx, "project", target.WorkItemID, id)
			if err != nil {
				t.Fatal(err)
			}
			notifications = append(notifications, a)
		},
	}
	tick := func() error { return repo.TickAttempt(ctx, &s, "project", target.WorkItemID, target.ID) }
	if err := repo.TickAttempt(ctx, &s, "foreign", target.WorkItemID, target.ID); err != nil || len(agent.keys) != 0 {
		t.Fatal("foreign attempt dispatched", err)
	}
	if err := tick(); err != nil || len(notifications) != 1 || notifications[0].TaskID != "task_one" || notifications[0].State != "running" {
		t.Fatalf("missing committed assignment: %+v %v", notifications, err)
	}
	if err := tick(); !errors.Is(err, archiveFailure) || len(notifications) != 1 {
		t.Fatal("premature completion before archival", notifications, err)
	}
	archiveFailure = nil
	if _, err := repo.DB.Exec(`CREATE TRIGGER fail_update BEFORE UPDATE ON work_attempts BEGIN SELECT RAISE(ABORT,'write failed'); END`); err != nil {
		t.Fatal(err)
	}
	if err := tick(); err == nil || len(notifications) != 1 {
		t.Fatal("notified on rollback", notifications, err)
	}
	if _, err := repo.DB.Exec(`DROP TRIGGER fail_update`); err != nil {
		t.Fatal(err)
	}
	for range 2 { // A stale wakeup after finalization cannot dispatch or notify again.
		if err := tick(); err != nil {
			t.Fatal(err)
		}
	}
	if len(agent.keys) != 1 || len(notifications) != 2 || !notifications[1].ProjectSaved || notifications[1].State != "awaiting_review" {
		t.Fatalf("unexpected dispatch or notifications: %q %+v", agent.keys, notifications)
	}
	if got, err := repo.Attempt(ctx, "project", other.WorkItemID, other.ID); err != nil || got.State != "queued" || got.DispatchStarted {
		t.Fatal("unrelated attempt changed", got, err)
	}
}

func TestResumeOnlyAuthorizedCodexParent(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, owner, worker, provider string
		capable                       bool
		want                          string
	}{
		{"continuation", "alice", "ws_a", "codex", true, "task_one"},
		{"older worker", "alice", "ws_a", "codex", false, ""},
		{"handoff", "bob", "ws_a", "codex", true, ""},
		{"moved", "alice", "ws_b", "codex", true, ""},
		{"provider change", "alice", "ws_a", "claude", true, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			repo := newRepo(t, filepath.Join(t.TempDir(), "work.db"))
			item, _, err := repo.CreateWork(ctx, shared.WorkItem{Provider: "codex", Model: "model", ChatOwnerID: "alice", ProjectID: "project_a", WorkspaceID: "ws_a", SpecificationPath: "work.md", SpecificationDigest: strings.Repeat("a", 64), Kind: "research", CreatedAt: time.Now()}, "create")
			if err != nil {
				t.Fatal(err)
			}
			first, err := repo.RunWork(ctx, item.ProjectID, item.ID, "run", time.Now())
			if err != nil {
				t.Fatal(err)
			}
			agent := &workAgent{lost: true}
			ws := &recoveringWorkspaces{workspace: shared.Workspace{ID: "ws_a", ProjectID: item.ProjectID}}
			scheduler := Scheduler{Repository: repo, Workspaces: ws, Lifecycle: workLifecycle{}, Agent: agent, Now: time.Now, Lock: func(...string) func() { return func() {} }}
			for range 2 {
				if err := repo.TickWork(ctx, &scheduler); err != nil {
					t.Fatal(err)
				}
			}
			next, err := repo.ContinueWork(ctx, item.ProjectID, item.ID, "continue", WorkRevision{ResumeCodex: tc.capable, ChatOwnerID: tc.owner, WorkspaceID: tc.worker, ExpectedAttemptID: first.ID, Path: "next.md", Digest: item.SpecificationDigest, Selection: &shared.AgentModel{Provider: tc.provider, Model: "model"}}, time.Now())
			if err != nil || next.ResumeTaskID != tc.want {
				t.Fatal("wrong parent", next, err)
			}
			ws.workspace.ID = tc.worker
			if err := repo.TickWork(ctx, &scheduler); err != nil || len(agent.keys) != 2 || agent.resumeTaskID != tc.want {
				t.Fatal("wrong parent dispatched", agent, err)
			}
		})
	}
}

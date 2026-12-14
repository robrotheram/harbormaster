package workspace

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"agent-workbench/internal/shared"
)

func TestProjectTaskCheckoutAcrossWorkers(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var input struct{ Messages []Message }
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
			t.Error(err)
			return
		}
		if len(input.Messages) == 2 {
			io.WriteString(w, `{"choices":[{"message":{"tool_calls":[{"id":"write","function":{"name":"write_file","arguments":"{\"path\":\"app/index.html\",\"content\":\"uncommitted\"}"}}]}}]}`)
		} else {
			io.WriteString(w, `{"choices":[{"message":{"content":"finished"}}]}`)
		}
	}))
	defer upstream.Close()
	project := t.TempDir()
	worker := func(id string) *Manager {
		cfg := Config{ID: id, ProjectID: "proj_test", HomeID: "home_" + id, DataDir: t.TempDir(), ProjectDir: project, Token: "test-workspace-token", InferenceURL: upstream.URL}
		m, err := New(cfg)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { m.Close() })
		if err := os.WriteFile(filepath.Join(m.root.Name(), "request.md"), []byte("write a file"), 0600); err != nil {
			t.Fatal(err)
		}
		return m
	}
	left, right := worker("ws_a"), worker("ws_b")
	submit := func(m *Manager, id, key string) shared.Task {
		in, _ := json.Marshal(map[string]string{"work_item_id": id, "instruction_path": "request.md", "idempotency_key": key})
		response := invoke(t, m.Handler(), "POST", "/v1/tasks/from-file", string(in))
		var task shared.Task
		if response.Code != 202 || json.Unmarshal(response.Body.Bytes(), &task) != nil {
			t.Fatal(response.Code, response.Body.String())
		}
		task = waitTask(t, m, task.ID)
		if task.State != "succeeded" {
			t.Fatal(task)
		}
		return task
	}
	task := submit(left, "work_first", "try-one")
	if b, err := left.tasks.Changes(t.Context(), task.ID); err != nil || !strings.Contains(string(b), "app/index.html") {
		t.Fatalf("missing snapshot: %s, %v", b, err)
	}
	const route = "/v1/worktrees/work_first/files"
	if got := invoke(t, right.Handler(), "POST", route+"/inspect", `{"path":"app/index.html"}`); got.Code != 200 {
		t.Fatal(got.Code, got.Body.String())
	}
	for _, dir := range []string{left.root.Name(), right.root.Name(), filepath.Join(project, "main")} {
		if _, err := os.Stat(filepath.Join(dir, "app/index.html")); !os.IsNotExist(err) {
			t.Fatalf("file escaped task into %s", dir)
		}
	}
	first := filepath.Join(project, "worktrees", "work_first")
	if err := os.WriteFile(filepath.Join(first, "unfinished.txt"), []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	submit(right, "work_first", "follow-up")
	if got := invoke(t, right.Handler(), "GET", route, ""); got.Code != 200 || !strings.Contains(got.Body.String(), "unfinished.txt") || strings.Contains(got.Body.String(), "request.md") {
		t.Fatal(got.Body.String())
	}
	submit(left, "work_other", "new-task")
	if got := invoke(t, left.Handler(), "GET", "/v1/worktrees/work_other/files", ""); got.Code != 200 || strings.Contains(got.Body.String(), "unfinished.txt") {
		t.Fatal(got.Body.String())
	}
	out, err := workspaceGit(t.Context(), first, nil, 256, "branch", "--show-current")
	if err != nil || strings.TrimSpace(string(out.Data)) != "task/work_first" {
		t.Fatal(out, err)
	}
	if got := invoke(t, left.Handler(), "POST", "/v1/tasks/from-file", `{"work_item_id":"work_other","instruction_path":"request.md","idempotency_key":"try-one"}`); got.Code != 409 {
		t.Fatal("conflicting receipt", got.Code)
	}
	if err := os.Symlink("../main/.git", filepath.Join(project, "worktrees", "work_link")); err != nil {
		t.Fatal(err)
	}
	if got := invoke(t, left.Handler(), "GET", "/v1/worktrees/work_link/files", ""); got.Code != 404 {
		t.Fatal("followed checkout link", got.Code)
	}
}

func TestConcurrentProjectWorktreeCreation(t *testing.T) {
	t.Parallel()
	project := t.TempDir()
	var wg sync.WaitGroup
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			ctx := context.Background()
			p, err := openProject(ctx, project)
			if err != nil {
				t.Error(err)
				return
			}
			defer p.Close()
			m := Manager{project: p}
			root, err := m.taskCheckout(ctx, "work_same", true)
			if err != nil {
				t.Error(err)
				return
			}
			root.Close()
		}()
	}
	wg.Wait()
	trees, err := workspaceGit(t.Context(), filepath.Join(project, "main"), nil, 4096, "worktree", "list", "--porcelain")
	if err != nil || strings.Count(string(trees.Data), "branch refs/heads/task/work_same") != 1 {
		t.Fatal(trees, err)
	}
}

func TestEveryRepositoryFollowsTheTaskAcrossWorkers(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	volume := t.TempDir()
	repositories := []shared.ProjectRepository{{Name: "api"}, {Name: "web"}}
	worker := func() *Manager {
		project, err := openProject(ctx, volume)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { project.Close() })
		return &Manager{project: project, cfg: Config{Repositories: repositories}}
	}
	a, b := worker(), worker()
	main, err := a.taskCheckout(ctx, "main", false)
	if err != nil {
		t.Fatal(err)
	}
	main.Close()
	git := func(dir string, args ...string) string {
		out, err := workspaceGit(ctx, dir, nil, 4096, args...)
		if err != nil {
			t.Fatal(args, err)
		}
		return strings.TrimSpace(string(out.Data))
	}
	for _, repo := range repositories {
		dir := filepath.Join(volume, "main", repo.Name)
		if err := os.WriteFile(filepath.Join(dir, "README.md"), []byte(repo.Name+" base\n"), 0600); err != nil {
			t.Fatal(err)
		}
		git(dir, "add", "README.md")
		git(dir, "-c", "user.email=test@example.org", "-c", "user.name=Tester", "commit", "-m", "Seed "+repo.Name)
	}
	task, err := a.taskCheckout(ctx, "work_first", true)
	if err != nil {
		t.Fatal(err)
	}
	task.Close()
	for _, repo := range repositories {
		dir := filepath.Join(volume, "worktrees", "work_first", repo.Name)
		if branch := git(dir, "branch", "--show-current"); branch != "task/work_first" {
			t.Fatal(branch)
		}
		if b, err := os.ReadFile(filepath.Join(dir, "README.md")); err != nil || string(b) != repo.Name+" base\n" {
			t.Fatal(repo, b, err)
		}
		if err = os.WriteFile(filepath.Join(dir, "README.md"), []byte(repo.Name+" edit"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	resumed, err := b.taskCheckout(ctx, "work_first", true)
	if err != nil {
		t.Fatal(err)
	}
	resumed.Close()
	other, err := b.taskCheckout(ctx, "work_second", true)
	if err != nil {
		t.Fatal(err)
	}
	other.Close()
	for _, repo := range repositories {
		for work, want := range map[string]string{"work_first": repo.Name + " edit", "work_second": repo.Name + " base\n"} {
			data, err := os.ReadFile(filepath.Join(volume, "worktrees", work, repo.Name, "README.md"))
			if err != nil || string(data) != want {
				t.Fatal(work, repo, string(data), err)
			}
		}
		q := shared.ProjectBrowseRequest{Checkout: "work_first", Action: "repository", Repositories: repositories, Query: shared.RepositoryQuery{Repository: repo.Name}}
		read := func() shared.RepositoryView {
			out := httptest.NewRecorder()
			BrowseProjectMode(volume, "project-browse", q, out)
			var v shared.RepositoryView
			if out.Code != 200 || json.Unmarshal(out.Body.Bytes(), &v) != nil {
				t.Fatal(out.Code, out.Body.String())
			}
			return v
		}
		view := read()
		if len(view.Commits) != 2 || view.Commits[0].Subject != "Seed "+repo.Name || len(view.Commits[0].Parents) != 1 || view.Commits[0].Parents[0] != view.Commits[1].ID || len(view.Commits[1].Parents) != 0 {
			t.Fatal(view)
		}
		q.Query.Commit = view.Commits[0].ID
		if view = read(); len(view.Paths) != 1 || view.Paths[0] != "README.md" {
			t.Fatal(view)
		}
		q.Query.Path = "README.md"
		if view = read(); !strings.Contains(view.Patch, "+"+repo.Name+" base") {
			t.Fatal(view)
		}
	}
}

func TestSingleNamedRepositoryUsesCheckoutRoot(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	repos := []shared.ProjectRepository{{Name: "api"}}
	dir := t.TempDir()
	project, err := openProject(ctx, dir, repos...)
	if err != nil {
		t.Fatal(err)
	}
	defer project.Close()
	worker := Manager{project: project, cfg: Config{Repositories: repos}}
	task, err := worker.taskCheckout(ctx, "work_single", true)
	if err != nil {
		t.Fatal(err)
	}
	defer task.Close()
	git, err := workspaceGit(ctx, task.Name(), nil, 128, "symbolic-ref", "--short", "HEAD")
	if err != nil || strings.TrimSpace(string(git.Data)) != "task/work_single" {
		t.Fatal(git, err)
	}
	if _, err := task.Lstat("api"); !os.IsNotExist(err) {
		t.Fatal("unexpected nested repository", err)
	}
	q := shared.ProjectBrowseRequest{Checkout: "work_single", Action: "repository", Repositories: repos, Query: shared.RepositoryQuery{Repository: "api"}}
	response := httptest.NewRecorder()
	BrowseProjectMode(dir, "project-browse", q, response)
	if response.Code != 200 || !strings.Contains(response.Body.String(), "Initialize project") {
		t.Fatal(response.Code, response.Body.String())
	}
}

func TestProjectFileReviewSize(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	name := filepath.Join(dir, "large.bin")
	f, err := os.Create(name)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	const limit = 32
	m := Manager{root: root}
	for _, size := range []int64{limit, limit + 1} {
		if err := f.Truncate(size); err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodPost, "/project", strings.NewReader(`{"path":"large.bin"}`))
		m.inspectReviewFileWithLimit(w, r, limit)
		if size > limit {
			if w.Code != http.StatusRequestEntityTooLarge {
				t.Fatalf("oversized file: %d", w.Code)
			}
			continue
		}
		var file shared.FileHandoff
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &file) != nil || int64(len(file.Content)) != size {
			t.Fatalf("review file at limit: status %d, bytes %d", w.Code, len(file.Content))
		}
	}
}

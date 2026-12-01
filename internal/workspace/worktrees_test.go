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

package workspace

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"agent-workbench/internal/shared"
)

// Exercise admission, the durable session binding, and the pinned CLI's JSONL
// and missing-rollout protocols without calling a subscription provider.
func TestCodexSessionContinuity(t *testing.T) {
	const thread = "01a2cc38-6f62-7b43-a11b-7f63d15639ce"
	const script = `#!/bin/sh
set -eu
input=$(cat)
printf '%s\n' "$WORKBENCH_TASK_ID" >> launches
case "$*" in
  *--last*) exit 10;;
  *--ephemeral*) exit 11;;
  *"resume ` + thread + ` -")
    case "$input" in *"Workspace delivery"*) exit 12;; esac
    case "$input" in
      "follow up") ;;
      "missing"|"ambiguous")
        if [ "$input" = ambiguous ]; then echo '{"type":"turn.started"}'; fi
        echo 'Error: thread/resume: thread/resume failed: no rollout found for thread id ` + thread + ` (code -32600)' >&2
        exit 1;;
      *) exit 13;;
    esac;;
  *)
    case "$input" in
      *"Workspace delivery"*"initial"|*"Workspace delivery"*"missing") ;;
      *) exit 14;;
    esac;;
esac
echo '{"type":"thread.started","thread_id":"` + thread + `"}'
while [ "$1" != "-o" ]; do shift; done
printf 'reply' > "$2"
`
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "codex"), []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+":/usr/bin:/bin")
	cfg := Config{ID: "ws_test", HomeID: "home_one", Token: "test-workspace-token", DataDir: t.TempDir(), CodexModel: "chosen-model"}
	m, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { m.Close() }()
	send := func(key, prompt, parent, want string) string {
		t.Helper()
		if err := os.WriteFile(filepath.Join(cfg.DataDir, "files/request.md"), []byte(prompt), 0600); err != nil {
			t.Fatal(err)
		}
		body := fmt.Sprintf(`{"provider":"codex","idempotency_key":"work:attempt_%s","instruction_path":"request.md","specification_digest":"%x","resume_task_id":"%s"}`, key, sha256.Sum256([]byte(prompt)), parent)
		response := invoke(t, m.Handler(), "POST", "/v1/tasks/from-file", body)
		var task shared.Task
		if response.Code != 202 || json.Unmarshal(response.Body.Bytes(), &task) != nil {
			t.Fatal(response.Code, response.Body.String())
		}
		if got := waitTask(t, m, task.ID); got.State != want {
			t.Fatal(prompt, got)
		}
		retry := invoke(t, m.Handler(), "POST", "/v1/tasks/from-file", body)
		if retry.Code != 200 || !strings.Contains(retry.Body.String(), task.ID) {
			t.Fatal("lost receipt", retry.Body.String())
		}
		if parent != "" {
			conflict := invoke(t, m.Handler(), "POST", "/v1/tasks/from-file", strings.Replace(body, parent, "task_other", 1))
			if conflict.Code != 409 {
				t.Fatal("allowed a change of parent on retry")
			}
		}
		snapshot := invoke(t, m.Handler(), "POST", "/v1/tasks/"+task.ID+"/context", "{}")
		if snapshot.Code != 200 || strings.Contains(snapshot.Body.String(), thread) || strings.Contains(snapshot.Body.String(), `"resume_codex":true`) != (want == "succeeded") {
			t.Fatal("invalid session capability", snapshot.Body.String())
		}
		return task.ID
	}
	first := send("one", "initial", "", "succeeded")
	if err := m.Close(); err != nil {
		t.Fatal(err)
	}
	m, err = New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	for _, wrong := range [][3]string{{"work_other", "chosen-model", ""}, {"", "another-model", ""}, {"", "chosen-model", shared.WorkKindDesktop}} {
		if m.tasks.TakeCodexSession(t.Context(), first, wrong[0], wrong[1], wrong[2]) != "" {
			t.Fatal("resumed with incompatible checkout, model or profile")
		}
	}
	second := send("two", "follow up", first, "succeeded")
	if m.tasks.HasCodexSession(t.Context(), first) {
		t.Fatal("parent remained resumable")
	}
	third := send("three", "missing", second, "succeeded")
	send("four", "ambiguous", third, "failed")
	if m.tasks.HasCodexSession(t.Context(), third) {
		t.Fatal("reused an uncertain thread")
	}
	launches, err := os.ReadFile(filepath.Join(cfg.DataDir, "files/launches"))
	if err != nil || len(strings.Fields(string(launches))) != 5 {
		t.Fatal("unexpected retry count", string(launches), err)
	}
}

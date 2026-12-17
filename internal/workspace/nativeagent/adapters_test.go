package nativeagent

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAdapterPlansUseOnlyExplicitWorkspaceAuthority(t *testing.T) {
	t.Setenv("OPENAI_API_KEY", "host-secret-must-not-cross")
	t.Setenv("ANTHROPIC_API_KEY", "host-secret-must-not-cross")
	root := t.TempDir()
	cfg := Config{DataDir: root, WorkDir: "/project/worktrees/work_test", HomeDir: root, Token: "workspace-api-only", InferenceGrant: "inference-only", InferenceURL: "http://192.0.2.42:8080", EgressURL: "http://egress.internal", CodexModel: "approved-codex", ClaudeModel: "approved-claude"}
	for _, provider := range []string{"codex", "claude"} {
		plan, code := prepare(cfg, provider)
		if code != "" {
			t.Fatal(provider, code)
		}
		if plan.resultFile != "" {
			defer os.Remove(plan.resultFile)
		}
		if !strings.Contains(strings.Join(plan.args, " "), cfg.WorkDir) {
			t.Fatal("bundled file and Git tools need the selected checkout", provider)
		}
		joined := strings.Join(plan.env, "\n")
		if !strings.Contains(joined, "NO_PROXY=127.0.0.1,localhost,inference-gateway,credential-broker,192.0.2.42\n") {
			t.Fatal("adapter proxies the configured inference gateway", provider)
		}
		if strings.Contains(joined, "host-secret") || !strings.Contains(joined, cfg.Token) || !strings.Contains(joined, cfg.InferenceGrant) {
			t.Fatal("adapter inherited host authority", provider)
		}
		args := strings.Join(plan.args, " ")
		if !strings.Contains(args, "workspace-files") || !strings.Contains(args, "project-git") {
			t.Fatal("adapter omitted bundled file/Git tools", provider)
		}
	}
	if _, code := prepare(cfg, "../../escape"); code != "PROVIDER_NOT_CONFIGURED" {
		t.Fatal("unrecognized provider accepted")
	}
	if _, err := os.Stat(filepath.Join(root, "escape")); !os.IsNotExist(err) {
		t.Fatal("invalid provider prepared persistent state")
	}
}

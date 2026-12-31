package nativeagent

import (
	"agent-workbench/internal/workspace/toolconfig"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

var threadID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func ValidThreadID(id string) bool { return threadID.MatchString(id) }

func prepareCodex(cfg Config, home string, env []string) (invocation, string) {
	var args []string
	var resultFile string

	if cfg.CodexModel == "" {
		return invocation{}, "PROVIDER_NOT_CONFIGURED"
	}
	codexHome := filepath.Join(home, ".codex")
	if os.MkdirAll(codexHome, 0700) != nil {
		return invocation{}, "STORAGE_UNAVAILABLE"
	}
	env = append(env, "CODEX_HOME="+codexHome, "WORKBENCH_INFERENCE_GRANT="+cfg.InferenceGrant)
	file, err := os.CreateTemp(home, "result-*.txt")
	if err != nil {
		return invocation{}, "STORAGE_UNAVAILABLE"
	}
	resultFile = file.Name()
	file.Close()
	args = []string{"exec", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", "--color", "never", "--json", "-m", cfg.CodexModel,
		"-c", `model_provider="workbench"`, "-c", `model_providers.workbench.name="Workspace subscription gateway"`,
		"-c", "model_providers.workbench.base_url=" + tomlString(strings.TrimRight(cfg.InferenceURL, "/")+"/codex"),
		"-c", `model_providers.workbench.wire_api="responses"`, "-c", `model_providers.workbench.env_key="WORKBENCH_INFERENCE_GRANT"`,
		"-c", `model_providers.workbench.supports_websockets=false`, "-o", resultFile}
	for _, entry := range toolconfig.Bundled() {
		mcpArgs, _ := json.Marshal(entry.Args(cfg.WorkDir))
		args = append(args, "-c", "mcp_servers."+entry.Name+".command="+tomlString(toolconfig.Command), "-c", "mcp_servers."+entry.Name+".args="+string(mcpArgs))
	}
	if cfg.ReasoningEffort != "" {
		args = append(args, "-c", "model_reasoning_effort="+tomlString(cfg.ReasoningEffort))
	}
	if !cfg.PersistCodex {
		args = append(args, "--ephemeral")
	} else if ValidThreadID(cfg.ResumeThreadID) {
		args = append(args, "resume", cfg.ResumeThreadID)
	}
	args = append(args, "-")

	return invocation{executable: "codex", args: args, env: env, resultFile: resultFile}, ""
}

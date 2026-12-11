package main

import (
	"agent-workbench/internal/shared"
	"agent-workbench/internal/workspace"
	"agent-workbench/internal/workspace/nativeagent"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http/httptest"
	"os"
	"os/signal"
	"syscall"
)

// XFS can return EDQUOT or ENOSPC for a project limit. A separate volume
// must still accept more data than the small volume could hold.
func probeVolumeQuota() error {
	file, err := os.CreateTemp("/data", "quota-probe-")
	if err != nil {
		return err
	}
	defer file.Close()
	block := make([]byte, 64<<10)
	for i := 0; i < 32; i++ {
		_, err = file.Write(block)
		if err == nil {
			err = file.Sync()
		}
		if err != nil {
			if i > 0 && (errors.Is(err, syscall.EDQUOT) || errors.Is(err, syscall.ENOSPC)) {
				control, openErr := os.CreateTemp("/project", "quota-control-")
				if openErr != nil {
					return openErr
				}
				defer control.Close()
				for i := 0; i < 32; i++ {
					if _, writeErr := control.Write(block); writeErr != nil {
						return writeErr
					}
				}
				return control.Sync()
			}
			return err
		}
	}
	return errors.New("quota was not enforced")
}

func main() {
	if len(os.Args) == 2 && os.Args[1] == "volume-quota-probe" {
		if err := probeVolumeQuota(); err != nil {
			slog.Error("storage probe failed", "error", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) == 3 && (os.Args[1] == "project-browse" || os.Args[1] == "project-browse-read" || os.Args[1] == "project-browse-prepare") {
		var input shared.ProjectBrowseRequest
		if json.Unmarshal([]byte(os.Args[2]), &input) != nil || !input.Valid() {
			os.Exit(2)
		}
		output := httptest.NewRecorder()
		workspace.BrowseProjectMode("/project", os.Args[1], input, output)
		if err := json.NewEncoder(os.Stdout).Encode(struct {
			Status int             `json:"status"`
			Body   json.RawMessage `json:"body"`
		}{output.Code, output.Body.Bytes()}); err != nil {
			os.Exit(1)
		}
		return
	}
	if code, handled := workspace.CommandSupervisor(os.Args[1:]); handled {
		os.Exit(code)
	}
	token, e := shared.Secret("WORKSPACE_TOKEN")
	if e != nil || token == "" {
		slog.Error("workspace token required")
		os.Exit(1)
	}
	grants, err := shared.ParseWorkerGrants(token)
	if err != nil {
		slog.Error("invalid worker credentials")
		os.Exit(1)
	}
	var matrix *shared.HermesMatrix
	if raw := os.Getenv("HERMES_MATRIX_CONFIG"); raw != "" {
		if json.Unmarshal([]byte(raw), &matrix) != nil {
			slog.Error("invalid Matrix configuration")
			os.Exit(1)
		}
	}
	var repositories []shared.ProjectRepository
	if raw := os.Getenv("PROJECT_REPOSITORIES"); raw != "" {
		if err := json.Unmarshal([]byte(raw), &repositories); err != nil || !shared.ValidProjectRepositories(repositories) {
			slog.Error("invalid project repositories")
			os.Exit(1)
		}
	}
	m, e := workspace.New(workspace.Config{Repositories: repositories, ProjectDir: os.Getenv("PROJECT_FILES_DIR"), HermesMCPTransport: nativeagent.MCPTransport(shared.Env("HERMES_MCP_TRANSPORT", "")), HermesMatrix: matrix, HermesModel: shared.Env("HERMES_MODEL", ""), ConnectionMode: shared.Env("WORKSPACE_CONNECTION_MODE", ""), EgressURL: shared.Env("EGRESS_URL", ""), ProjectID: shared.Env("PROJECT_ID", "default"), HomeID: shared.Env("AGENT_HOME_ID", ""), AgentKind: shared.Env("AGENT_KIND", ""), Name: shared.Env("WORKSPACE_NAME", ""), Console: shared.Env("WORKSPACE_T3", "false") == "true", Branch: shared.Env("WORKSPACE_BRANCH", ""), DefaultProvider: shared.Env("WORKSPACE_AGENT", ""), CodexModel: shared.Env("CODEX_MODEL", ""), ClaudeModel: shared.Env("CLAUDE_MODEL", ""), ID: shared.Env("WORKSPACE_ID", "local"), DataDir: shared.Env("DATA_DIR", "/data"), Token: grants.Workspace, Grants: grants, InferenceURL: shared.Env("INFERENCE_URL", "http://inference-gateway:8080"), BrokerURL: shared.Env("BROKER_URL", "http://credential-broker:8080"), Model: shared.Env("INFERENCE_MODEL", "fixture"), MonitorProcesses: shared.Env("MONITOR_PROCESSES", "true") == "true"})
	if e != nil {
		if errors.Is(e, workspace.ErrPreReleaseSchema) {
			slog.Error(workspace.ErrPreReleaseSchema.Error())
		} else {
			slog.Error("workspace storage initialization failed")
		}
		os.Exit(1)
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	e = shared.ServeContext(ctx, shared.Env("LISTEN_ADDR", ":8080"), m.Handler())
	closeErr := m.Close()
	if e != nil {
		slog.Error("workspace server stopped")
		os.Exit(1)
	}
	if closeErr != nil {
		slog.Error("workspace supervisor cleanup failed")
		os.Exit(1)
	}
}

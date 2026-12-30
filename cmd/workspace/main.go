package main

import (
	"agent-workbench/internal/shared"
	"agent-workbench/internal/workspace"
	"agent-workbench/internal/workspace/provider"
	"agent-workbench/internal/workspacetools"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http/httptest"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"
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

func ensureProvider() error {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	return provider.Ensure(ctx, os.Getenv("WORKSPACE_AGENT"))
}

// Alpine's mise gates lockfiles behind experimental mode. Use binary
// distributions of Node and Python so workers don't need compilers.
func execMise() error {
	for key, value := range map[string]string{
		"MISE_EXPERIMENTAL": "1", "MISE_ALL_COMPILE": "0",
		"MISE_NODE_COMPILE": "0", "MISE_PYTHON_COMPILE": "0",
	} {
		if err := os.Setenv(key, value); err != nil {
			return err
		}
	}
	return syscall.Exec("/usr/bin/mise", os.Args, os.Environ())
}

func main() {
	// The task image shares one executable across the supervisor
	// and workspace tools. Dispatch before reading supervisor credentials.
	switch filepath.Base(os.Args[0]) {
	case "mise":
		slog.Error("could not launch mise", "error", execMise())
		os.Exit(1)
	case "workbench-tools", "workbench-desktop", "workbench-preview", "workbench-analysis":
		workspacetools.Main()
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "link-providers" {
		if err := provider.LinkCommands(); err != nil {
			slog.Error("could not link provider commands", "error", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "install-provider" {
		if err := ensureProvider(); err != nil {
			slog.Error("provider installation failed", "error", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "volume-quota-probe" {
		if err := probeVolumeQuota(); err != nil {
			slog.Error("storage probe failed", "error", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "review-reader" {
		if err := serveReviewReader(); err != nil {
			slog.Error("review reader stopped", "error", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "refresh-review-db" {
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Minute)
		defer cancel()
		if err := workspace.RefreshReviewDB(ctx); err != nil {
			slog.Error("Trivy database refresh failed", "error", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) == 3 && (os.Args[1] == "project-browse" || os.Args[1] == "project-browse-read" || os.Args[1] == "project-browse-prepare") {
		var input shared.ProjectBrowseRequest
		var err error
		if os.Args[2] == "-" {
			err = json.NewDecoder(io.LimitReader(os.Stdin, shared.ProjectBrowseWireLimit)).Decode(&input)
		} else {
			err = json.Unmarshal([]byte(os.Args[2]), &input)
		}
		if err != nil || !input.Valid() {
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
	var repositories []shared.ProjectRepository
	if raw := os.Getenv("PROJECT_REPOSITORIES"); raw != "" {
		if err := json.Unmarshal([]byte(raw), &repositories); err != nil || !shared.ValidProjectRepositories(repositories) {
			slog.Error("invalid project repositories")
			os.Exit(1)
		}
	}
	singleProvider := os.Getenv("WORKBENCH_SINGLE_PROVIDER") == "true"
	if singleProvider {
		if err := ensureProvider(); err != nil {
			slog.Error("provider startup failed", "error", err)
			os.Exit(1)
		}
	}
	m, e := workspace.New(workspace.Config{SingleProvider: singleProvider, Repositories: repositories, ProjectDir: os.Getenv("PROJECT_FILES_DIR"), ConnectionMode: shared.Env("WORKSPACE_CONNECTION_MODE", ""), EgressURL: shared.Env("EGRESS_URL", ""), ProjectID: shared.Env("PROJECT_ID", "default"), HomeID: shared.Env("AGENT_HOME_ID", ""), AgentKind: shared.Env("AGENT_KIND", ""), Name: shared.Env("WORKSPACE_NAME", ""), Console: shared.Env("WORKSPACE_T3", "false") == "true", Branch: shared.Env("WORKSPACE_BRANCH", ""), DefaultProvider: shared.Env("WORKSPACE_AGENT", ""), CodexModel: shared.Env("CODEX_MODEL", ""), ClaudeModel: shared.Env("CLAUDE_MODEL", ""), ID: shared.Env("WORKSPACE_ID", "local"), DataDir: shared.Env("DATA_DIR", "/data"), Token: grants.Workspace, Grants: grants, InferenceURL: shared.Env("INFERENCE_URL", "http://inference-gateway:8080"), BrokerURL: shared.Env("BROKER_URL", "http://credential-broker:8080"), Model: shared.Env("INFERENCE_MODEL", "fixture"), MonitorProcesses: shared.Env("MONITOR_PROCESSES", "true") == "true"})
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

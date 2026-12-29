package main

import (
	assistant "agent-workbench/assistant/protocol"
	"agent-workbench/internal/api"
	"agent-workbench/internal/datasources"
	"agent-workbench/internal/gateway"
	"agent-workbench/internal/projectfiles"
	"agent-workbench/internal/runtime/controllerclient"
	"agent-workbench/internal/shared"
	"agent-workbench/internal/store"
	"agent-workbench/internal/workspacesvc"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5"
	"io"
	"log/slog"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

func validProductionDatabase(dsn string) bool {
	u, err := url.Parse(dsn)
	if err != nil || (u.Scheme != "postgres" && u.Scheme != "postgresql") || u.Host == "" {
		return false
	}
	q, err := url.ParseQuery(u.RawQuery)
	if err != nil || len(q["sslmode"]) != 1 || q.Get("sslmode") != "verify-full" {
		return false
	}
	config, err := pgx.ParseConfig(dsn)
	if err != nil || strings.HasPrefix(config.Host, "/") || config.TLSConfig == nil || config.TLSConfig.InsecureSkipVerify {
		return false
	}
	for _, fallback := range config.Fallbacks {
		if strings.HasPrefix(fallback.Host, "/") || fallback.TLSConfig == nil || fallback.TLSConfig.InsecureSkipVerify {
			return false
		}
	}
	return true
}

// Unlike hard resource budgets, a soft limit can be disabled with zero.
func workerSoftLimit(key string, fallback int) int {
	value, err := strconv.ParseUint(os.Getenv(key), 10, 31)
	if err != nil {
		return fallback
	}
	return int(value)
}

func main() {
	token, e := shared.Secret("CONTROL_TOKEN")
	if e != nil || token == "" {
		slog.Error("control token required")
		os.Exit(1)
	}
	runtimeToken, e := shared.Secret("CONTROLLER_TOKEN")
	if e != nil || runtimeToken == "" || runtimeToken == token {
		slog.Error("a distinct controller token is required")
		os.Exit(1)
	}
	dsn, e := shared.Secret("DATABASE_URL")
	if e != nil || dsn == "" {
		slog.Error("database connection required")
		os.Exit(1)
	}
	if os.Getenv("HARBORMASTER_PRODUCTION") == "true" && !validProductionDatabase(dsn) {
		slog.Error("production requires a PostgreSQL URL with sslmode=verify-full")
		os.Exit(1)
	}
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer cancel()
	limits := store.DefaultWorkerMetadataLimits()
	limits.History.Rows = shared.IntEnv("WORKER_HISTORY_MAX_ROWS", limits.History.Rows)
	limits.History.Bytes = shared.IntEnv("WORKER_HISTORY_MAX_BYTES", limits.History.Bytes)
	limits.Tasks.Rows = shared.IntEnv("WORKER_OBSERVATION_MAX_ROWS", limits.Tasks.Rows)
	limits.Tasks.Bytes = shared.IntEnv("WORKER_OBSERVATION_MAX_BYTES", limits.Tasks.Bytes)
	limits.ReportOnly = os.Getenv("WORKER_METADATA_REPORT_ONLY") == "true"
	db, e := store.OpenWithMetadataLimits(ctx, dsn, limits)
	if e != nil {
		if errors.Is(e, store.ErrPreReleaseSchema) {
			slog.Error(store.ErrPreReleaseSchema.Error())
		} else {
			slog.Error("metadata database unavailable")
		}
		os.Exit(1)
	}
	defer db.DB.Close()
	projectTokens := map[string]string{}
	if path := os.Getenv("PROJECT_TOKENS_FILE"); path != "" {
		f, err := os.Open(path)
		if err != nil {
			slog.Error("project token configuration unavailable")
			os.Exit(1)
		}
		decoder := json.NewDecoder(io.LimitReader(f, 1<<20))
		err = decoder.Decode(&projectTokens)
		f.Close()
		if err != nil {
			slog.Error("invalid project token configuration")
			os.Exit(1)
		}
		for credential, project := range projectTokens {
			if len(credential) < 32 || strings.ContainsAny(credential, " \r\n\t") || credential == token || credential == runtimeToken || !shared.ValidID(project) {
				slog.Error("invalid project token configuration")
				os.Exit(1)
			}
		}
	}
	used := map[string]bool{token: true, runtimeToken: true}
	for projectToken := range projectTokens {
		used[projectToken] = true
	}
	subscriptionToken, err := shared.Secret("SUBSCRIPTION_GATEWAY_TOKEN")
	if err != nil {
		slog.Error("subscription gateway credential unavailable")
		os.Exit(1)
	}
	controller := shared.Env("CONTROLLER_URL", "http://runtime-controller:8080")
	var verifySubscriptionGrant func(context.Context, string, string, string) bool
	var resolverCert tls.Certificate
	subscriptionOnly := os.Getenv("GATEWAY_MODE") == "subscription"
	if subscriptionOnly && subscriptionToken == "" {
		slog.Error("subscription mode requires a resolver credential")
		os.Exit(1)
	}
	if subscriptionToken != "" {
		serviceToken, secretErr := shared.Secret("GATEWAY_SERVICE_TOKEN")
		verify, verifierErr := gateway.NewVerifier(controller, serviceToken)
		if secretErr != nil || verifierErr != nil || len(subscriptionToken) < 32 || strings.ContainsAny(subscriptionToken, " \r\n\t") ||
			subscriptionToken == serviceToken || used[subscriptionToken] || used[serviceToken] {
			slog.Error("subscription resolver requires its own credential and runtime verification")
			os.Exit(1)
		}
		used[subscriptionToken] = true
		used[serviceToken] = true
		resolverCert, err = tls.LoadX509KeyPair(os.Getenv("SUBSCRIPTION_RESOLVER_CERT_FILE"), os.Getenv("SUBSCRIPTION_RESOLVER_KEY_FILE"))
		if err != nil {
			slog.Error("subscription resolver TLS certificate or key unavailable")
			os.Exit(1)
		}
		verifySubscriptionGrant = func(ctx context.Context, grant, workspace, project string) bool {
			id, err := verify(ctx, grant, "inference")
			return err == nil && id.WorkspaceID == workspace && id.ProjectID == project
		}
	}
	var credentialKeys api.CredentialKeys
	key, keyErr := shared.Secret("CREDENTIAL_ENCRYPTION_KEY")
	keyring, ringErr := shared.Secret("CREDENTIAL_ENCRYPTION_KEYRING")
	legacy, legacyErr := shared.Secret("CREDENTIAL_LEGACY_DECRYPTION_KEY")
	if keyErr != nil || ringErr != nil || legacyErr != nil || (key != "" && keyring != "") {
		slog.Error("credential encryption configuration unavailable")
		os.Exit(1)
	}
	if key != "" {
		credentialKeys = api.CredentialKeys{Active: "default", Keys: map[string]string{"default": key}}
	}
	if keyring != "" && gateway.Decode([]byte(keyring), &credentialKeys) != nil {
		slog.Error("invalid credential encryption keyring")
		os.Exit(1)
	}
	if (key != "" || keyring != "") && credentialKeys.Validate(token) != nil {
		slog.Error("invalid credential encryption keyring")
		os.Exit(1)
	}
	if legacy != "" {
		if credentialKeys.Legacy != "" {
			slog.Error("configure the legacy decryption key in one place")
			os.Exit(1)
		}
		credentialKeys.Legacy = legacy
	}
	creators := make(map[string]bool)
	for _, email := range strings.FieldsFunc(os.Getenv("PROJECT_CREATOR_EMAILS"), func(r rune) bool { return r == ',' || r == '\n' }) {
		creators[strings.ToLower(strings.TrimSpace(email))] = true
	}
	keys := map[string]string{}
	for _, name := range []string{"DASHBOARD_READ_TOKEN", "DASHBOARD_HUMAN_SIGNING_KEY", "PROJECT_SIGNING_KEY", "MCP_TOKEN", "MCP_EXCHANGE_TOKEN", "DASHBOARD_LOCAL_OPERATOR_TOKEN", "ASSISTANT_TOKEN", "MATRIX_CONTROL_TOKEN"} {
		value, err := shared.Secret(name)
		if err != nil || (value != "" && (len(value) < 32 || used[value] || strings.ContainsAny(value, " \r\n\t"))) {
			slog.Error("invalid scoped credential configuration", "name", name)
			os.Exit(1)
		}
		keys[name] = value
		if value != "" {
			used[value] = true
		}
	}
	if legacy := credentialKeys.Legacy; legacy != "" && (len(legacy) < 32 || used[legacy] || strings.ContainsAny(legacy, " \r\n\t")) {
		slog.Error("invalid legacy decryption key")
		os.Exit(1)
	}
	for _, key := range credentialKeys.Keys {
		if used[key] || key == credentialKeys.Legacy {
			slog.Error("credential encryption keys must be distinct from other service credentials")
			os.Exit(1)
		}
	}
	files, err := configureProjectFiles(ctx)
	if err != nil {
		slog.Error("project file storage configuration failed")
		os.Exit(1)
	}
	if keys["MCP_EXCHANGE_TOKEN"] != "" {
		if keys["PROJECT_SIGNING_KEY"] == "" || keys["MCP_TOKEN"] == "" {
			slog.Error("MCP exchange requires project signing and default project credentials")
			os.Exit(1)
		}
	}
	workspaceConfig := workspacesvc.Config{
		WorkerDefaults: shared.WorkerLimitDefaults{
			Global:  workerSoftLimit("MAX_RUNNING_WORKSPACES", 4),
			Project: workerSoftLimit("MAX_RUNNING_WORKSPACES_PER_PROJECT", 2),
		},
		Limits: shared.WorkspaceLimits{
			Created:           int(shared.IntEnv("MAX_WORKSPACES", 100)),
			CreatedPerProject: int(shared.IntEnv("MAX_WORKSPACES_PER_PROJECT", 0)),
			CreatedPerUser:    int(shared.IntEnv("MAX_WORKSPACES_PER_USER", 0)),
			CPU:               float64(shared.IntEnv("CPU_QUOTA_MILLICORES", 4000)) / 1000,
			Memory:            shared.IntEnv("MEMORY_QUOTA_BYTES", 4<<30),
		},
		SharedWorkspaceID: os.Getenv("SHARED_WORKSPACE_ID"),
	}
	today, err := assistant.NewClient(os.Getenv("ASSISTANT_URL"), keys["ASSISTANT_TOKEN"])
	if err != nil {
		slog.Error("invalid assistant configuration")
		os.Exit(1)
	}
	if keys["MATRIX_CONTROL_TOKEN"] != "" && today == nil {
		slog.Error("Matrix requires the assistant service")
		os.Exit(1)
	}
	sources, err := datasources.Load(os.Getenv("PROJECT_DATA_SOURCES_FILE"))
	if err != nil {
		slog.Error("invalid project data sources file")
		os.Exit(1)
	}
	server := api.New(db, controllerclient.NewClient(controller, runtimeToken), api.Config{DataSources: sources, MatrixToken: keys["MATRIX_CONTROL_TOKEN"], Assistant: today, Config: workspaceConfig, MCPExchangeToken: keys["MCP_EXCHANGE_TOKEN"], MCPToken: keys["MCP_TOKEN"], ForgeConfigPath: os.Getenv("WORKBENCH_FORGE_CONFIG"), ProjectFiles: files, Version: os.Getenv("HARBORMASTER_VERSION"), DashboardReadToken: keys["DASHBOARD_READ_TOKEN"], DashboardLocalOperatorToken: keys["DASHBOARD_LOCAL_OPERATOR_TOKEN"], HumanSigningKey: keys["DASHBOARD_HUMAN_SIGNING_KEY"], ProjectSigningKey: keys["PROJECT_SIGNING_KEY"], PlatformAdminEmails: shared.PlatformAdminEmails(), ProjectCreatorEmails: creators, MaxProjectsPerUser: int(shared.IntEnv("MAX_PROJECTS_PER_USER", 5)), CredentialKeys: credentialKeys, RequireScopedCredentials: true, SubscriptionGatewayToken: subscriptionToken, RequireAgentSelection: subscriptionOnly, DefaultWorkProvider: os.Getenv("WORKSPACE_AGENT"), VerifySubscriptionGrant: verifySubscriptionGrant, ProvisionProjectNamespaces: shared.Env("PROVISION_PROJECT_NAMESPACES", "false") == "true", WorkspaceMemory: shared.IntEnv("WORKSPACE_MEMORY_BYTES", 1<<30), Token: token, ProjectTokens: projectTokens, HealthEndpoints: map[string]string{"Runtime controller": shared.Env("CONTROLLER_URL", "http://runtime-controller:8080") + "/healthz", "Inference gateway": "http://inference-gateway:8080/healthz", "Credential broker": "http://credential-broker:8080/healthz", "GitHub egress gateway": "http://egress-gateway:8080/healthz", "MCP": "http://mcp:8080/healthz"}})
	if os.Getenv("SHARED_WORKSPACE_ID") != "" {
		if _, err := server.EnsureSharedWorkspace(ctx); err != nil {
			slog.Error("shared workspace provisioning failed")
			os.Exit(1)
		}
	}
	var workers sync.WaitGroup
	workers.Go(func() { server.Run(ctx) })
	if subscriptionToken != "" {
		workers.Go(func() {
			if shared.ServeTLSContext(ctx, ":8443", server.SubscriptionResolverHandler(), resolverCert) != nil {
				slog.Error("subscription resolver listener stopped")
				cancel()
			}
		})
	}
	workers.Go(func() {
		if shared.ServeContext(ctx, shared.Env("READ_LISTEN_ADDR", ":8081"), server.DashboardHandler()) != nil {
			slog.Error("dashboard read listener stopped")
			cancel()
		}
	})
	workers.Go(func() {
		if shared.ServeContext(ctx, shared.Env("LISTEN_ADDR", ":8080"), server.Handler()) != nil {
			slog.Error("control API stopped")
			cancel()
		}
	})
	<-ctx.Done()
	workers.Wait()
}

func configureProjectFiles(ctx context.Context) (projectfiles.Blobs, error) {
	endpoint := os.Getenv("PROJECT_FILES_ENDPOINT")
	if endpoint == "" {
		return nil, nil
	}
	createBucket := os.Getenv("PROJECT_FILES_CREATE_BUCKET") == "true"
	if endpoint != "http://rustfs:9000" && !strings.HasPrefix(endpoint, "https://") {
		return nil, errors.New("project file storage requires HTTPS outside the local RustFS network")
	}
	accessKey, err := shared.Secret("PROJECT_FILES_ACCESS_KEY")
	if err != nil {
		return nil, err
	}
	secretKey, err := shared.Secret("PROJECT_FILES_SECRET_KEY")
	if err != nil {
		return nil, err
	}
	backend, err := projectfiles.NewRustFS(endpoint, os.Getenv("PROJECT_FILES_BUCKET"), accessKey, secretKey)
	if err != nil {
		return nil, err
	}
	if createBucket {
		initCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for {
			if err := backend.EnsureBucket(initCtx); err == nil {
				break
			}
			select {
			case <-initCtx.Done():
				return nil, initCtx.Err()
			case <-ticker.C:
			}
		}
	}
	return backend, nil
}

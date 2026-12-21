+++
title = "Operate and release Harbormaster"
linkTitle = "Operations"
+++

## Support status

| Deployment or feature | Supported use | Operator requirements |
| --- | --- | --- |
| Kubernetes Agent Sandbox with Kata | Single team or trusted pilot | Verify Kata, CNI policy, separate project namespaces, and retained storage on your cluster. Complete the [deployment checks](../k3s.md#verify-the-cluster). |
| Docker Compose | Local development | Bind published ports to loopback. Use synthetic workloads. |
| Firecracker | Experimental | Use a dedicated KVM host and pinned artifacts. Validate the jail and host channels before running work. |
| Multi-tenant hosting | Unsupported | The control plane keeps locks and quota reservations in process. Tenant capacity controls and recovery require further work. |

## Deployment limits

Run one control-plane replica. Its lifecycle locks and quota reservations are
process-local; increasing replicas is not a supported availability strategy.
PostgreSQL holds platform metadata. Workspace volumes hold private SQLite state,
files, and agent homes. PostgreSQL backups cover metadata and encrypted credentials.
Back up workspace volumes separately to preserve user work.

The default Compose deployment is a local development installation. Keep its
published ports bound to loopback. The local dashboard requires the operator password. Hosted deployments combine approved sign-in with project membership for project routes. See [deployment setup](../deployment.md) before serving a shared installation.

## Release gates

[GitHub Actions](../../../../.github/workflows/check.yml) runs Go module verification,
formatting, builds, vet and race tests, a PostgreSQL 18 contract, Python contracts,
frontend formatting and unit tests, Compose validation and Go, Dockerfile,
Kubernetes and workflow linting. Dashboard pull requests also run Chromium
tests. Merges to `main` and release tags skip browser tests, including when a
tag needs a fresh image build. Tests use synthetic credentials
and data. Never add production secrets to CI.

Before a release:

1. Run `make check` and `docker compose config --quiet`.
   Run `make postgres-check` with `TEST_DATABASE_URL` pointing to disposable
   PostgreSQL 18. See [CONTRIBUTING](../development/contributing.md).
2. Run `make go-vuln-check` from the repository root and `npm audit` from `dashboard/`. Review findings in build dependencies and shipped code.
3. Require a green GitHub Actions run on the exact commit being released. Review
   `git status --short` and `git diff --check`; ensure all required new source
   files are included and local configuration/secrets are excluded.
4. Build the deployment images on a disposable host with `make up`, then run
   `make smoke` in fixture mode. Record the commit, image digests, architecture,
   Compose version and selected runtime. Unit tests do not verify packaged
   native tools or real network/VM isolation.
5. Run the selected runtime's live acceptance and a restore rehearsal. Do not
   claim production readiness for experimental adapters based on simulated tests.

After the checks pass, follow [container publishing](../container-publishing.md#releasing-and-deploying) to tag the release and update deployment overlays.

## Operate project file storage

Docker Compose runs RustFS on a private network shared with the control plane. `make bootstrap` generates its credentials for new and existing checkouts. RustFS listens on the internal S3 endpoint and stores objects on the `project-files` volume.

For other deployments, provision a private RustFS bucket. Configure `PROJECT_FILES_ENDPOINT`, `PROJECT_FILES_BUCKET`, `PROJECT_FILES_ACCESS_KEY_FILE`, and `PROJECT_FILES_SECRET_KEY_FILE` on the control plane. Use TLS and a bucket-scoped account with object read, write, and delete permissions. Keep RustFS off worker networks. With the endpoint unset, project file storage is unavailable.

Back up PostgreSQL together with the RustFS bucket. Retain every object referenced by any supported database recovery point. Verify a restored project file’s digest with all workers stopped.

## Upgrade and recovery

Use the [checkpoint verification drill](backup-drill.md) to test a disposable restore.

For a Kubernetes worker that reports `NETWORK_POLICY_UNAVAILABLE` after resume, see [Repair a stale network policy label after resume](troubleshooting.md#network-policy-unavailable-after-a-kubernetes-worker-resumes).

Before changing versions, stop accepting new work and stop workspaces through
the workbench. Confirm active tasks have finished or were explicitly cancelled.
Record workspace IDs, volume associations, runtime configuration and the current
release's image digests. Stop the control plane before taking the final metadata
backup so scheduling/lifecycle writes cannot race the recovery checkpoint.

Take a PostgreSQL logical backup with `pg_dump` and verify it can be restored to
an isolated PostgreSQL instance. Snapshot stopped workspace volumes using the
storage driver's supported procedure. Keep `.local/secrets`, mounted credentials,
and deployment configuration in encrypted,
access-controlled backup storage, separately from source control. Treat all
backups as sensitive. Do not copy live SQLite database files without a consistent
SQLite backup or a stopped workspace.

Migrations run at control-plane startup. There is no general down-migration
contract. If an upgrade fails, retain failed-state diagnostics, stop the new
version and restore the matching pre-upgrade metadata/volume checkpoint with the
previous images. Do not run an old binary against an unverified newer schema.
Restoring state does not undo external side effects such as commits or provider
requests; reconcile them before resuming work. Never use
`docker compose down --volumes` as an upgrade or troubleshooting step.

### Upgrade from a deployment that uses Vault

Before upgrading, keep a recovery copy of the old deployment and its Vault data.

1. For native subscriptions, remove `principals` from the gateway's `subscriptions`
   policy and configure the HTTPS resolver. After rollout, import fresh provider login
   files in **Connections** and bind the accounts to the workers that use them.
   See [subscription setup](../subscription-agents.md).
2. For real broker operations, put each existing client certificate chain and
   private key in a mounted PEM file. Replace the permission's `vault_path` with
   a `certificate` name. Set `projects` to the approved project IDs and remove
   the top-level `vault` policy. See
   [gateway configuration](gateway-configuration.md).
3. For Compose, run `make bootstrap` to create the resolver credential before
   recreating the services. Once the replacement credentials work, stop the old
   Vault container. Preserve its data volume for rollback.

### Pre-release database recreation

If startup reports an incompatible pre-release schema, create fresh metadata and guest databases. Keep the old databases and their migration records for recovery.

1. Stop the deployment and take the matching backups described above. Retain the
   previous images and deployment configuration so you can restore that checkpoint.
2. Provision an empty metadata database and point the control plane's
   `DATABASE_URL` or `DATABASE_URL_FILE` at it. For a SQLite deployment, use a new
   file path. For Compose or Kubernetes PostgreSQL, provision a fresh database
   and update the deployment's database URL secret.
3. Start the new deployment and recreate workspaces using fresh guest storage.
   The supervisor creates `homes/<home-id>/workspace.db` under the workspace
   data directory. Export project files you need to retain and import them into
   the new workspaces. The old guest database
   holds task receipts, history, artifacts and retained-service records. Keep it
   with its original backup and images.
4. Verify workspace creation and recreate the remaining platform metadata the
   deployment needs, including schedules and integration bindings. Preserve
   unrelated volumes.

## Security release upgrade

Run `make bootstrap` before restarting Compose. Bootstrap creates the local dashboard read and operator credentials if they are missing. Set `DOCKER_SOCKET_GID` to the numeric socket group before running Compose directly.

If the database contains credentials encrypted with the former control token, rotate `CONTROL_TOKEN`. Supply the previous value to the control plane as `CREDENTIAL_LEGACY_DECRYPTION_KEY_FILE`. Keep the active encryption key configured. Re-save the affected integration credentials before removing the legacy key.

Configure scoped credentials before restarting a hosted dashboard. `MAX_PROJECTS_PER_USER` defaults to five. Reissue project credentials after rotating the project signing key. [Hosted sign-in](../authkit.md)

## Worker capacity

Project administrators can set a worker limit in **Project settings → General**. Platform administrators can set a separate global worker limit in **Platform → Workers**. Both count running and pending workers. A start that would exceed either value shows a warning in the dashboard. Automatic starts and API calls also remain available above the thresholds.

The control plane uses the environment defaults below until an administrator saves a value for that scope. Saved values persist in the metadata database and take effect without a restart. Set either value to zero to disable its warning. The control plane no longer uses `MAX_RUNNING_WORKSPACES_PER_USER`.

CPU and memory reservations last until the controller confirms a stop. Retained workers count until deletion. Exceeding a resource budget or a retained worker quota returns HTTP 429 with the scope and limit. Shared mode still uses one workspace.

| Control-plane variable | Default | Capacity |
| --- | ---: | --- |
| `MAX_WORKSPACES` | 100 | Retained workspaces |
| `MAX_RUNNING_WORKSPACES` | 4 | Global worker limit |
| `CPU_QUOTA_MILLICORES` | 4000 | Total CPU available to workers |
| `MEMORY_QUOTA_BYTES` | 4294967296 | Total memory available to workers |
| `MAX_WORKSPACES_PER_PROJECT` | 0 | Retained workspaces per project |
| `MAX_RUNNING_WORKSPACES_PER_PROJECT` | 2 | Project worker limit |
| `MAX_WORKSPACES_PER_USER` | 0 | Retained workspaces per creator |

### Choose a lightweight worker

Run `make up` to build the Compose images and update the services. In **Agents → Create worker**, select **Codex (lightweight)** or **Claude (lightweight)**. Each template runs one native provider with Git, Bash, ripgrep, file and Git MCP tools, a terminal, Python, DuckDB, Node.js, npm, mise and skills. Configure the [provider account and model](../subscription-agents.md) before running a task.

Both choices use one image. The first start for each provider launches a short-lived installer from that image. It downloads only the selected native CLI from `registry.npmjs.org`, checks its SHA-512 digest against `workspace/package-lock.json`, and saves it in a Docker volume. The installer uses the Docker bridge and receives no worker credentials or project files. Worker network restrictions remain in effect.

Workers in the same deployment mount the provider cache read-only. Subsequent starts use the local copy, even offline. A new CLI digest needs a fresh download. Budget disk space for each cached version and for a temporary archive during installation. If the first start times out, the installer can continue for up to five minutes. Retry the start to use the completed download.

The worker starts desktop apps and web previews on demand. The desktop supports Wayland and software-rendered X11. The standard images omit the Mesa graphics stack. Apps that depend on EGL, GLX or GPU acceleration need a runtime with the required graphics libraries and drivers.

The built-in analysis tools can inspect, query and preview CSV and Parquet files offline. For extra libraries, use a project environment with access to the Python package index. For example, run these commands in the worker terminal to keep DuckDB available alongside pandas and Matplotlib.

```sh
python3 -m venv --system-site-packages .venv
.venv/bin/python -m pip install pandas matplotlib
```

Use worker setup to pin other tool versions with mise. Downloading new tools requires network access to their publishers. Choose the full worker for T3 or switching providers. Existing workers keep their template. Branches created from the dashboard inherit the parent's template.

Compose sets `WORKSPACE_TASK_IMAGE` on the Docker runtime controller. For other Docker deployments, load this image on the runtime host and set that variable to offer both templates. The full image remains `WORKSPACE_IMAGE`.

### Diagnose an interrupted agent run

In the worker’s **Activity** view, **Background activity** means processes are still running after the last agent task ended. An open desktop or web preview can keep the worker running. The activity log records changes between this state and an active run. The live counters show process counts.

- **Execution timeout** means the native agent reached its 10-minute deadline. Review the changes and continue with a smaller task.
- **Worker out of memory** means the agent received `SIGKILL` and the worker’s [cgroup v2](https://docs.kernel.org/admin-guide/cgroup-v2.html) `oom_kill` counter increased during the run. The worker also records a memory event when a build or preview process is killed. Check the host kernel log for the process name.
- **Agent killed** means the agent received `SIGKILL` without a confirmed increase in that counter. Check host logs for the cause. Some runtimes do not expose per-worker cgroup counters.

On a small worker, try a single build job and stop unused previews. For a Rust development build that can omit debug symbols, use [Cargo’s environment overrides](https://doc.rust-lang.org/cargo/reference/config.html) for one command, such as `CARGO_PROFILE_DEV_DEBUG=0 cargo build -j1`. If the build still runs out of memory, review worker allocation and the deployment budget together.

### Fit more workers on a Compose host

Each standard worker reserves one CPU and `WORKSPACE_MEMORY_BYTES` (1 GiB by default). Compose admits up to four of these workers with the default budgets. For six workers on a host with six CPUs and 6 GiB available **after** allowing for the platform and other workloads, set these values in `.env` and run `make up`.

```dotenv
CPU_QUOTA_MILLICORES=6000
MEMORY_QUOTA_BYTES=6442450944
```

Opening an interactive T3 console on a full worker adds a server process that starts again when the worker restarts. Use `docker stats` during representative builds, agent runs and simultaneous starts to check memory and CPU headroom. Workers share image layers on the same Docker host.

Docker allocates a private bridge subnet for each worker. Stopped workers can still hold their networks. If startup returns `DOCKER_ADDRESS_POOL_EXHAUSTED`, inspect `docker network ls` and `docker network inspect <name>` for retained networks. Plan enough non-overlapping subnets in the Docker daemon's address pools for all retained workers and platform networks. Increasing CPU or memory quotas alone cannot resolve subnet exhaustion.

### Kubernetes capacity

Kubernetes resource quotas apply independently. New project worker namespaces omit the pod count cap. Existing namespaces keep their quotas. Check `kubectl -n <worker-namespace> describe resourcequota workspace-quota` before increasing concurrency. Review the existing `pods` entry and allow for runtime overhead in CPU and memory budgets. Changing a dashboard warning leaves these resources unchanged.

Hosted native desktop pairing is disabled. Browser-based worker consoles and
previews continue to use workspace connection tickets.

For an unresponsive guest, an administrator can call
`POST /v1/workspaces/{id}/force-stop` with a normal idempotency key. This
bypasses guest quiescing and preserves the workspace volume. Processes and
unfinished tasks can be interrupted.

## Health, shutdown and diagnostics

Start with `docker compose ps` and `docker compose logs --since=15m --tail=200`.
`/healthz` is service-specific liveness/readiness; a healthy process does not
establish upstream login validity, successful agent execution or isolation.
Check workspace activity and the selected runtime when a task cannot progress.

Standalone HTTP services handle SIGINT/SIGTERM, drain active requests for ten
seconds and then cancel remaining request contexts. Compose allows thirty
seconds before forcible termination. Handlers must honor cancellation; upgraded
connections and external processes have their own lifecycle requirements.
A forced stop can interrupt work; inspect retained task state on restart rather
than automatically replaying external actions.

For support, record the release commit/image digests, backend, service health,
time window (UTC), opaque project/workspace/task IDs, operation and safe error
code, plus relevant sanitized logs. Do not attach `.env`, secret files, database
URLs, authorization headers, private transcripts, raw backups or browser traces
from a real operator session to public issues. Rotate any accidentally disclosed
credential; deleting an issue does not revoke it.

### Worker metadata capacity

The control plane measures the UTF-8 JSON bytes it persists for each workspace. History defaults to 20,000 rows and 64 MiB. Observed tasks default to 10,000 rows and 16 MiB. Set positive limits with `WORKER_HISTORY_MAX_ROWS`, `WORKER_HISTORY_MAX_BYTES`, `WORKER_OBSERVATION_MAX_ROWS`, and `WORKER_OBSERVATION_MAX_BYTES`. These defaults are starting values for workload measurement.

Set `WORKER_METADATA_REPORT_ONLY=true` to measure quota crossings during rollout. The 2 MiB response bound and 96 KiB per-record bound apply in both modes. The `worker_metadata_usage` table records local row and byte counts, attempted and admitted bytes, rejected records and the size of the first blocked history record. The history cursor advances through the accepted prefix. Raising capacity or pruning stored rows allows capture to resume. Control-plane task submissions retain their ownership records and can still be accepted at the observation cap. Existing data stays in place on upgrade.

## Limit Docker workspace storage

For shared Docker hosts, place the Docker daemon's volume store on dedicated XFS
storage mounted with `pquota`. Keep PostgreSQL, object storage and host logs on
separate filesystems. Reserve enough capacity for the sum of workspace and
project quotas, images and administrative overhead.

Set `DOCKER_DATA_QUOTA_BYTES` and `DOCKER_PROJECT_QUOTA_BYTES` to positive
decimal byte counts in the Compose environment. For example, 4294967296 bytes
limits each worker home to 4 GiB and 17179869184 bytes limits each shared project
to 16 GiB. Set both values to zero to select the original local-volume policy.
Deploy the worker image and controller together. The controller starts a
disposable worker at startup and requires a kernel quota error after a successful
write. Inspect its startup logs if it cannot serve requests. Mounts verify the
volume name, Docker driver, size option and ownership labels.

The Docker local volume driver applies XFS project quotas on mount. Inspect
`docker volume inspect VOLUME` for the configured size and ownership.
On the host, use `xfs_quota -x -c 'report -pbh' MOUNT` to monitor usage and
`df -h MOUNT` for remaining host capacity. A full volume reports a quota error to
its writer. Preserve the volume and stop the worker before recovering files.

### Migrate existing volumes

1. Stop provisioning and all writers, including every worker sharing a project.
   Back up both worker and project volumes. Verify the backup can be restored.
2. Inspect each old volume with `docker volume inspect VOLUME`. Compare its
   allocated bytes with the proposed limit. Refuse migration if the contents
   exceed that limit. Include headroom for metadata and writes during recovery.
3. Create a local volume named `VOLUME-bounded` with
   `docker volume create --driver local --opt size=BYTES`, supplying the old
   volume's `workbench.*` labels with one `--label key=value` argument per label
   and the new name as the last argument. Use the project limit for shared
   checkout volumes. Each project has one shared volume across its workers.
4. Mount both volumes in an offline maintenance container. Mount the source
   read-only. Copy with `rsync -aHAX --numeric-ids /source/ /target/`.
   Run `rsync -aHAXnci --delete --numeric-ids /source/ /target/` and require
   successful exit and empty output to verify contents, ownership and metadata.
5. Keep the source volume. Enable the limits, recreate stopped workers and check
   their files. The controller refuses to create an empty replacement when a
   volume from the other policy exists. To roll back, stop all writers, back up
   the bounded volumes and synchronize subsequent writes to the original volumes
   before restoring the original policy and recreating workers.

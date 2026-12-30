+++
title = "Deploy Harbormaster"
+++

## Choose a runtime

- Use [Docker Compose](#start-the-local-compose-deployment) for local development and synthetic tests.
- Use [Kubernetes with Agent Sandbox and Kata](#install-the-kubernetes-reference-deployment) for the reference deployment.
- Use [Firecracker](firecracker.md) for experimental microVM testing on a dedicated host.

See [support status](operations/_index.md#support-status) for network policies and isolation requirements.

## Start the local Compose deployment

1. Clone or download the repository. Install Docker Engine, its Compose plugin, Make, and the Go version in [go.mod](../../../go.mod). Use a Linux Docker host with `/var/run/docker.sock` and an account that can access it. Run `docker info` and `docker compose version` to check access.
2. From the repository root, run `make up`.

   ```sh
   make up
   docker compose ps
   ```

   The command creates missing local credentials, builds platform and worker images, and waits for the services to start. Bootstrap preserves existing credentials and copies [.env.example](../../../.env.example) to `.env` when needed. If a port is already in use, change the corresponding port in `.env` before retrying.

   If Node.js and npm are installed, `make up` also [checks for a Codex update](development/_index.md#build-a-workspace-image) and may change `workspace/package.json` and `workspace/package-lock.json`.
3. Open [the dashboard](http://127.0.0.1:8080/app/). Sign in as `operator` using the password in `.local/secrets/dashboard_local_password`.
4. With the default fixture configuration, run `make smoke`. The check submits a synthetic task, retries the submission, and reads the same result after a worker restart. It stops the smoke-test worker at the end of a successful run.

| Endpoint | Default address | Access |
| --- | --- | --- |
| Dashboard | `http://127.0.0.1:8080/app/` | Local Basic authentication |
| Management API | `http://127.0.0.1:8090` | Control plane bearer credential |
| MCP | `http://127.0.0.1:8082/mcp` | Project credential or the bootstrap MCP credential for `default` |

PostgreSQL and the runtime controller use private Compose networks. Keep the default host publications on loopback. If you change `CONTROL_PORT`, set `CONTROLPLANE_URL` to the new URL when you run the operator CLI or `make smoke`.

With project worktrees enabled, the Docker controller [refreshes the Trivy vulnerability database](development/_index.md#refresh-the-trivy-database) on startup and daily. Allow the updater outbound registry access and reserve disk space for two copies of the database during refresh. Reviews can start while the first download runs. Dependency checks become available when it finishes.

### Prepare a team pilot

Give each team member a [hosted sign-in](authkit.md) so reviewers can verify who tested a critical change. Connect the project repositories, enable project worktrees, and invite the team. Use a regular member account to check that a reviewer can open a feature candidate without access to the author's worker.

Size the worker pool for simultaneous runs. The Compose defaults reserve up to four CPUs and 4 GiB across workers. Four workers at one CPU and 1 GiB each use that entire allowance. Reading the board and planning a fifth feature do not need another worker. If a fifth worker must run at once, check host capacity, worker reservations, `CPU_QUOTA_MILLICORES`, `MEMORY_QUOTA_BYTES` and the per-project and per-user worker limits. Leave resources for builds, the control plane, repository readers and testing. Rehearse a conflicting edit and a failed retest before scaling up.

Upgrade the dashboard, control plane, runtime controller and worker images together. The review protocol now separates approval from local integration. Older clients that try a direct merge cannot complete the new sequence.

## Configure inference and credentials

- Personal Project Agent tasks require project worktrees and the project file object store. Compose enables both by default. Keep `PROJECT_WORKTREES=true` and configure `PROJECT_FILES_ENDPOINT`, the bucket and the storage credentials. Include the checkout volume and the entire bucket in project backups. The control plane stores immutable task records under each project’s `work/` prefix outside the editable file index.
- Keep `GATEWAY_MODE=fixture` and `INFERENCE_MODEL=fixture` for synthetic tests.
- For Codex or Claude with a subscription, configure the provider and model, then follow [subscription setup](subscription-agents.md). Choose a personal default for each provider. The default Compose policy does not enable personal subscriptions.
- For API-key inference or certificate-backed data requests, configure each gateway, mount its scoped credentials, and verify its allowed destinations. Follow [gateway configuration](operations/gateway-configuration.md).
- For hosted sign-in, configure WorkOS AuthKit or OAuth2 Proxy with a human signing key. If you use Compose, remove the dashboard's local operator credential and mount. [Configure hosted sign-in](authkit.md)

Keep `.env` and `.local/secrets` private. Back up the credential encryption keys with the database. [Upgrade deployments with legacy credentials](operations/_index.md#security-release-upgrade)

## Install the Kubernetes reference deployment

1. Prepare a cluster with ValidatingAdmissionPolicy, NetworkPolicy enforcement, a working Kata handler, and a CSI StorageClass that supports ReadWriteOncePod. The application base includes Agent Sandbox. Follow [cluster dependency setup](operations/cluster-dependencies.md) for Kata.
2. Create an environment overlay based on [the example overlay](../../../deploy/kubernetes/overlays/example/kustomization.yaml). Pin the platform and worker images to digests from the same release. Configure the StorageClass, project bindings and destination policy, ingress class, selectors, DNS, and TLS.
3. Provision a PostgreSQL database and the Secrets required by the rendered workloads. [Kubernetes configuration guide](operations/kubernetes.md)
4. Create any required namespaces and cluster prerequisites through your environment's provisioning process. Render the overlay, check it against the cluster API, then review the diff. Replace the context and overlay path before running these commands.

   ```sh
   kubectl kustomize /path/to/environment
   kubectl --context YOUR_CONTEXT apply --server-side --dry-run=server -k /path/to/environment
   kubectl --context YOUR_CONTEXT diff --server-side -k /path/to/environment
   ```

   `kubectl diff` exits with status 1 when it finds differences.
5. Apply the reviewed overlay. Check rollout and pod status in the platform namespace.

   ```sh
   kubectl --context YOUR_CONTEXT apply --server-side -k /path/to/environment
   kubectl --context YOUR_CONTEXT -n harbormaster get deployments,pods
   kubectl --context YOUR_CONTEXT -n harbormaster rollout status deployment/dashboard
   ```
6. Sign in over HTTPS and check access with an account that has project membership. For hosted previews, configure wildcard DNS, wildcard TLS, and ingress to the dashboard. Run the [live runtime, network, and restore checks](k3s.md) on a disposable installation.

Use the [release inventory](container-publishing.md) for image names and digests. Keep the control plane at one replica. Keep MCP and the control plane private.

## Enable shared task checkouts

Docker Compose enables project worktrees by default. Each project uses one Docker volume for Git files. Each worker retains its own data volume for credentials, task history, and private instructions.

On Kubernetes, use dedicated project worker namespaces and a filesystem StorageClass that supports ReadWriteMany and advisory file locks. All workers attached to a project claim can edit its checkouts and Git metadata. Each worker keeps its home and credentials on its private ReadWriteOncePod claim.

1. Set `KUBERNETES_PROJECT_WORKTREE_STORAGE_CLASS` on the runtime controller to the shared filesystem's StorageClass name.
2. Create the following claim in the project's `hm-wrk-*` namespace. Replace the four placeholders with the namespace, project ID, deployment ID, and StorageClass name.

   ```yaml
   apiVersion: v1
   kind: PersistentVolumeClaim
   metadata:
     name: harbormaster-project-checkouts
     namespace: WORKER_NAMESPACE
     labels:
       workbench.project: PROJECT_ID
       workbench.deployment: DEPLOYMENT_ID
   spec:
     accessModes: [ReadWriteMany]
     volumeMode: Filesystem
     storageClassName: SHARED_STORAGE_CLASS
     resources:
       requests:
         storage: 10Gi
   ```

3. Start a worker that has the project checkout feature. To attach the claim to an existing worker, stop and start it after its active work finishes.
4. Open the worker terminal and run `git -C /project/main worktree list`. Start a new task and run the command again to see its branch.
5. Include the project claim in your backups. The main checkout, task branches, and uncommitted files share its lifetime.

## Stop, upgrade, and recover

For Compose, let active work finish or cancel it. Stop the workers in **Agents**, then run `make down`. Dynamically created workers have a separate lifecycle from the Compose services. `make down` keeps the named volumes. The `--volumes` option deletes Compose volumes, including PostgreSQL data.

When upgrading Compose from PostgreSQL 17 to 19, stop writers, take a logical dump with the old server, and verify a restore into a fresh volume using PostgreSQL 19 before switching volumes. Keep the original volume for rollback. Compose sets `PGDATA` to the mounted metadata directory on both versions.

Before you upgrade, record the current image digests and stop new work. Capture one recovery point for PostgreSQL, workspace volumes, and the corresponding secrets. Test the restore on a separate installation. See [backup, upgrade, and recovery procedures](operations/_index.md#upgrade-and-recovery) for migration and rollback details.

If your previous deployment used Vault, follow the [credential migration steps](operations/_index.md#upgrade-from-a-deployment-that-uses-vault).

## Check an unhealthy installation

| Symptom | Check |
| --- | --- |
| Local dashboard returns 401 | Use `operator` and the password from the same checkout's `.local/secrets/dashboard_local_password`. |
| Dashboard exits after hosted auth is configured | Remove the local operator credential from the dashboard. Verify the read token and human signing key on both services. |
| Workspace remains stopped | Open **Agents**, then **Check & start**. Read the failed policy, runtime, or quota check before retrying. |
| Fixture task works, but native inference fails | Check the provider model, worker subscription binding, and gateway destination policy. |
| Kubernetes pods are pending | Check pod events, the Kata RuntimeClass, and PVC binding. Keep existing PVCs attached to their recorded owners. |
| Preview fails after hosted sign-in | Check wildcard DNS and TLS, ingress routing, and whether the preview service is still active. |

For Compose diagnostics, start with `docker compose ps` and `make logs`. Service health checks report whether the service is reachable. Use the fixture test or the relevant live acceptance procedure to check actual work execution.

## PostgreSQL connections

The control plane opens up to 25 PostgreSQL connections per process. Set `POSTGRES_MAX_OPEN_CONNS` to a positive integer to change the limit. The pool keeps up to five idle connections and retires connections after 30 minutes. SQLite uses one connection.

### Kubernetes review readers

A project with a dedicated worker namespace and a shared checkout claim can run an isolated Trivy reader. List the project IDs in `KUBERNETES_REVIEW_PROJECTS` on the runtime controller, separated by commas. Keep the list empty on installations without readers.

- Deploy the full workspace image with `/usr/local/bin/service review-reader` as a non-root Kata service named `review-reader` on port 8080 in each selected worker namespace. Set `PROJECT_ID`. Supply `REVIEW_READER_TOKEN_FILE` from a per-project Secret named `review-reader` with a random token of at least 32 characters in `token`. Label the Secret with `workbench.project` and `workbench.project-claim` using the project ID and checkout PVC UID. Rotate it if replacing the claim.
- Mount the project claim read-only at `/project` and a 96 MiB memory volume at `/tmp`. Use a read-only root filesystem, disable service account tokens and omit worker homes and grants. Use the controller's [reader policy](https://github.com/robrotheram/harbormaster/blob/main/internal/runtime/kubernetes/review_reader.go) with no egress and ingress only from the runtime controller. Allow the controller to reach that service.
- For dependency checks, mount a dedicated Trivy cache read-only at `/opt/review/cache`. Schedule `/usr/local/bin/service refresh-review-db` in a separate Pod with write access to just that cache and outbound access to the public registries. The shared filesystem must support advisory locks and same-volume renames. Secret and configuration checks remain available during the initial download.
- Reserve 5 CPU, 5 GiB of memory, five claims and 44 GiB of storage in the namespace quota for these projects. Keep the existing worker limits in a separate quota scoped to the workspace priority class. Allow one additional Pod for the reader and one for its updater.

Verify an approval preview and scan against the same revision, confirm the report includes a database date, and confirm requests without a reader token are rejected. Use **Retry scan** to refresh a cached unavailable result.

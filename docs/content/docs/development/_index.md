+++
title = "Develop Harbormaster"
linkTitle = "Development"
+++

Start here when you need to change Harbormaster. Use the code map to find the owner of a feature, then choose the smallest check that exercises the change. The root [AGENTS.md](../../../../AGENTS.md) gives coding agents the same starting context.

## Set up the repository

Install the Go version in [go.mod](../../../../go.mod), Node.js 24, npm, Python 3.12 or later, and Make. Install Docker Engine and Compose to run the platform or its smoke test. The source checks fetch dependencies and run without provider accounts.

```sh
git clone https://github.com/robrotheram/harbormaster.git
cd harbormaster
go mod download
npm --prefix dashboard ci
```

## Find the code you need

| Change | Start here |
| --- | --- |
| Project permissions, worker startup, or task dispatch | [Backend ownership](code-map.md#backend-ownership) and [request flows](../architecture/request-flows.md) |
| Dashboard interactions | [Frontend development](frontend.md) and the feature folder in `dashboard/src/features/` |
| Worker previews or agent-generated outputs | [Preview and output behaviour](preview.md) |
| Datasets, charts, or reports | [Extend data analysis](analysis.md) and the [analysis API](../architecture/analysis-api.md) |
| Documentation or diagrams | [Build and serve the docs](#build-and-serve-the-docs) |

## Run the frontend against a local backend

1. Start the [local Compose deployment](../deployment.md#start-the-local-compose-deployment).
2. From the repository root, run `npm --prefix dashboard run dev`.
3. Open `http://127.0.0.1:5173/app/` or use the port Vite reports. Sign in with the local dashboard credentials if prompted.

Set `WORKBENCH_PROXY_TARGET` when the dashboard uses another address. Use the built dashboard origin to test hosted authentication, connection pages, and isolated previews. The [frontend guide](frontend.md) lists the test hosts and suites.

## Build a workspace image

`make up`, `make workspace`, and `make workspace-lightweight` check npm for the latest stable Codex release. To check without building, run `make update-codex`. A successful upgrade updates `workspace/package.json` and `workspace/package-lock.json`. Review and commit both files together. The inference gateway reads the worker version from the same manifest at build time.

If Node.js or npm is unavailable, or a Linux package is missing, the build keeps the existing pin. Direct Docker builds and release builds use the committed versions. Rebuild the gateway and workers together to refresh the model list. Running Docker workers pick up the new image on their next stop and start.

Run `make workspace-lightweight` to build one image for Codex and Claude without T3. Use `make workspace` to include the full image. To build the shared image directly, run this command from the repository root.

```sh
docker build -f workspace/Dockerfile --target workspace-task -t agent-workbench-workspace-task:dev .
```

The [lightweight task templates](../operations/_index.md#choose-a-lightweight-worker) set `WORKSPACE_AGENT` to `codex` or `claude`. The controller runs `service install-provider` to prepare a missing cache before starting the worker. The same Go executable starts the supervisor and launches mise with the Alpine settings. For standalone runs, mount a writable Docker volume at `/opt/provider-cache` on the first start and set `WORKSPACE_AGENT`. Use a separate volume per provider.

The following tests check the image size, download each locked CLI into a disposable volume, then run the worker offline with a read-only root filesystem and provider cache. They exercise CSV and Parquet previews, npm, the web server, Wayland and X11.

```sh
HARBORMASTER_TASK_TEST_IMAGE=agent-workbench-workspace-task:dev go test -count=1 -v ./cmd/workspace -run TestTaskImage
```

The Alpine image includes a glibc Python runtime for DuckDB and manylinux wheels. When updating mise, check that worker setup can apply two successive tool changes and restore the resulting lockfile.

Use the full image for T3 or for switching between providers. Run its offline check with both native providers installed.

```sh
docker build -f workspace/Dockerfile --target workspace -t harbormaster-workspace:local .
HARBORMASTER_DEV_TEST_IMAGE=harbormaster-workspace:local go test -count=1 -v ./cmd/workspace -run '^TestDevelopmentImage$'
```

Both images build the same software-rendered Xwayland server against their own system libraries. The desktop test opens a real X11 connection and reports the server’s proportional memory usage. Compare builds on the same host with the same previews running. Image size measures storage, and the worker’s memory limit applies separately at runtime.

The [worker Dockerfile](../../../../workspace/Dockerfile) uses the repository root as its build context for shared Go code. The `workspace/` directory also holds pinned tool dependencies and the viewer patch. See the [Firecracker guest build](../firecracker.md#installation) for the guest image target.

### Refresh the Trivy database

The full `workspace` image builds Trivy from a checksum-verified source archive with pinned security updates and embedded checks. The Docker runtime controller keeps the vulnerability database in `harbormaster-trivy-db-v2`, a local volume shared across projects and deployments on the same Docker daemon. Allow about 2 GB for the database and space for a second copy and temporary downloads during updates.

With the isolated project reader enabled, the controller starts a short-lived updater at startup and at midnight UTC. The updater can reach the Trivy registry and write to the volume. It receives no project files, worker credentials or Docker socket. A successful download covers the rest of the UTC day, including controller restarts. The updater validates a staged copy before replacing the active database. Each review uses the same database for both sides of the comparison.

If an update fails, the controller logs a warning and retries within an hour. The last working copy stays available. Check `docker compose logs runtime-controller`, free space and outbound registry access if updates keep failing. The database refresh runs independently of image builds.

Security scans run offline with the database mounted read-only. Until the first download finishes, secret and configuration checks can still run. Missing data or data older than seven days makes a report incomplete. Select **Rescan** after a successful refresh to bypass a cached result. Deployments without the isolated project reader report the scan as unavailable.

To test a built image, run the following command with access to Docker and the Trivy registry. The test creates disposable project and database volumes, checks partial coverage, downloads the database and runs an offline comparison.

```sh
HARBORMASTER_READER_TEST_IMAGE=harbormaster-workspace:local go test -count=1 -timeout 12m ./internal/runtime/docker -run '^TestLiveProjectVolumeReader$'
```

The reader compares at most 4,096 regular files and 16 MiB per side across repositories. It returns up to 512 findings and reports skipped inputs. It scans filesystem dependencies, configuration and suspected secrets. It does not scan container images or Git history.

## Check your changes

Run checks that exercise the changed behavior, then run `make check` from the repository root.

| Check | Command |
| --- | --- |
| Go formatting, build, race tests, vet, plus frontend and Kubernetes checks | `make check` |
| Slowest Go tests and packages in a fresh race-enabled run | `make test-timings` |
| Workspace HTTP and lifecycle tests | `go test -race ./internal/api ./internal/workspacesvc` |
| Frontend unit tests | `npm --prefix dashboard test` |
| TypeScript checks | `npm --prefix dashboard run typecheck` |
| Kubernetes manifest and deployment contracts | `make kubernetes-check` |
| Hugo documentation, navigation, and diagrams | `make docs-build` |
| Compose configuration | `docker compose config --quiet` |
| Go dependency review | `make go-vuln-check` |

Format changed Go files with `gofmt`. For frontend changes, use `npm --prefix dashboard run format`. Review the diff before committing.

### Run browser tests

Run `npm --prefix dashboard run test:browser:install` to install Chromium and Firefox. Run `make browser-check` from the repository root. See [browser suites](frontend.md#browser-suites) for system dependencies, individual specs, and the dashboard connection-page suite.

### Check PostgreSQL and the running platform

1. For a metadata change, set `TEST_DATABASE_URL` to disposable PostgreSQL 18. Use a role that can create schemas. Run `make postgres-check`.
   For DuckDB integration tests, set `WORKBENCH_ANALYSIS_PYTHON` to a Python interpreter with DuckDB installed and run `go test -race -tags integration ./internal/workspace/analysis`.
2. For image, container lifecycle, or fixture execution changes, run `make up` and then `make smoke` on a local development installation.
3. For provider, storage, ingress, or isolation changes, run the relevant [deployment acceptance procedure](../deployment.md) on the intended infrastructure.

## Build and serve the docs

Install [Hugo](https://gohugo.io/installation/) v0.147.9 or later. Run `make docs` from the repository root and open `http://localhost:1313/`. Hugo reloads the site when you edit a page.

Edit Markdown in `docs/content/docs/`. Use a section's `_index.md` for its overview and `docs/data/navigation.toml` for sidebar entries. Use relative Markdown links to pages and repository files so they work in GitHub source views. Hugo resolves page links to site URLs and links to other repository files to GitHub. If a published page moves, add its old URL to `aliases` in the new page's front matter.

Run `make docs-build` to regenerate `public/` and remove old output. To test a site hosted under a URL prefix, set `HUGO_BASEURL` to the full URL with a trailing slash. The [Pages workflow](../../../../.github/workflows/docs-pages.yml) publishes changes to the [documentation site](https://robrotheram.github.io/harbormaster/) from `main`.

### Update an architecture diagram

Find the source in [the architecture diagrams directory](../architecture/diagrams). The C4 views and selected request flows use `.drawio` files. Open the file in [diagrams.net](https://app.diagrams.net/) or [draw.io Desktop](https://github.com/jgraph/drawio-desktop/releases). Export it as SVG using the diagram’s original colours. With draw.io Desktop, you can export all diagrams.net sources from the repository root.

```sh
diagram_dir=docs/content/docs/architecture/diagrams
drawio --export --format svg --theme light --embed-svg-fonts false \
	--border 16 --output "$diagram_dir" "$diagram_dir/"*.drawio
```

For a flow with a `.mmd` source, use Mermaid CLI.

```sh
for diagram in docs/content/docs/architecture/diagrams/*.mmd; do
	npx --yes @mermaid-js/mermaid-cli@11.12.0 \
		-i "$diagram" -o "${diagram%.mmd}.svg" -c docs/mermaid.json -b '#171717'
done
```

Keep the source and its SVG together. Update the image's alternative text if the flow changes. Hugo serves the checked-in SVGs.

### Capture a dashboard screenshot

Use a local dashboard with a sample project or the synthetic fixtures in [dashboard browser tests](../../../../dashboard/tests). Use dark mode and capture the controls needed for the step. Save the PNG in `docs/static/screenshots/` and describe the controls in the image’s alternative text. Keep real project data and credentials out of captures.

## Prepare a change for review

Follow the [contribution guide](contributing.md) for compatibility, test evidence, and pull request details.

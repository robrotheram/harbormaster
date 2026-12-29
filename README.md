<img src="docs/static/icon.svg" width="64" height="64" alt="">

# Harbormaster

Harbormaster is a workbench for software and research agents. Give an agent a task, follow its progress in the browser, and review the changes, reports, or running application with your team. Each worker keeps its files and conversation history between runs.

Plan tasks in **Overview**, chat with agents in **Workspaces**, and use **Review** to approve a result or request changes. You can also [open a worker in T3 Code](docs/content/docs/interactive-workspaces.md) or [connect an external agent through MCP](docs/content/docs/project-workbench.md#connect-an-external-agent).

## Try it locally

The default Docker Compose setup uses synthetic responses. Without a provider account, you can verify that retrying a submission creates only one task and that its result survives a worker restart.

Use a Linux host with Docker Engine, the Compose plugin, Make, and the Go version in [go.mod](go.mod). Your account needs access to `/var/run/docker.sock`.

```sh
git clone https://github.com/robrotheram/harbormaster.git
cd harbormaster
make up
make smoke
```

When you see `Functional smoke passed`, open [the dashboard](http://127.0.0.1:8080/app/) and sign in as `operator`. The password is in `.local/secrets/dashboard_local_password`. Run `make down` to stop the local services.

If you have no projects yet, choose **Projects → Add sample project** to [try eight planned tasks](docs/content/docs/user-guide.md#try-london-weather) without starting a worker. You can also [export a project](docs/content/docs/user-guide.md#export-and-import-a-project) to start another project.

To have an agent write files, [configure a provider](docs/content/docs/deployment.md#configure-inference-and-credentials) and [run your first agent task](docs/content/docs/work-conversations.md).

## Deployment limits

Keep Compose on loopback for local development. The Kubernetes reference deployment uses Agent Sandbox and Kata for a single trusted team. Firecracker support is experimental. Harbormaster does not support multi-tenant hosting. See [runtime requirements and limits](docs/content/docs/operations/_index.md#support-status).

## Documentation

- [Published documentation](https://robrotheram.github.io/harbormaster/) includes the [dashboard guide](docs/content/docs/user-guide.md) and a [step-by-step CLI walkthrough](docs/content/docs/getting-started.md).
- [Architecture](docs/content/docs/architecture/_index.md) covers system context, service boundaries, and deployment choices.
- [Assistant service](assistant/README.md) explains how to enable the personal Today list and the optional [encrypted Matrix bot](assistant/README.md#enable-the-matrix-bot).
- [Contributing](CONTRIBUTING.md) covers setup, code ownership, and checks. Coding agents can start with [AGENTS.md](AGENTS.md).
- [Deployment](docs/content/docs/deployment.md) covers local and Kubernetes installation.

Run `make docs` to preview the documentation locally. See [how to build and serve the docs](docs/content/docs/development/_index.md#build-and-serve-the-docs).

[MIT license](LICENSE)

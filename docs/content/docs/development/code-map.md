+++
title = "Code map and dependency rules"
+++

Use this map to find the package that owns a change. See the [component views](../architecture/components.md) for runtime relationships.

## Backend ownership

| Package | Responsibility |
| --- | --- |
| `assistant/` | Optional Today order service, encrypted Matrix bot and their PostgreSQL storage. Both services use `assistant/protocol` for control plane calls. |
| `internal/api` | HTTP decoding, project authorization, and application operation composition |
| `internal/designroom` | Diagram formats, view selection, and Mermaid validation |
| `internal/dashboard` | Browser sign-in, explicit ingress routes, worker attachment, and frontend assets |
| `internal/mcpserver` | Authenticated MCP transport backed by a bounded control-plane client |
| `internal/lifecycle` | Workspace state projection, idle-stop rules, and network transition rules |
| `internal/workspacesvc` | Startup, readiness, quota reservation, and applied workspace configuration |
| `internal/orchestration` | Work attempts, scheduled occurrences, dispatch, and recovery. Its repository owns scheduling SQL. |
| `internal/projectplan` | Versioned project plan format, validation and retry fingerprints |
| `internal/store` | Platform metadata, ownership checks, profile revisions, and startup migrations |
| `internal/store/storetest` | Independent copies of a migrated SQLite database for application tests |
| `internal/testutil` | HTTP transport, TLS certificate, and preview archive fixtures for Go tests |
| `internal/runtime/protocol` | Runtime requests, capabilities, generation grants, and workspace route policy |
| `internal/runtime/controllerclient` | Client for authenticated runtime-controller operations |
| `internal/runtime/{docker,kubernetes,firecracker}` | Runtime lifecycle and provider-specific isolation controls |
| `internal/workspace` | Worker supervisor, task and file endpoints, and history and activity collection |
| `internal/workspace/filetools` | Filesystem operations confined to an owned `os.Root` |
| `internal/workspace/taskstore` | Private SQLite task schema, durable acceptance, and recovery |
| `internal/workspace/nativeagent` | Codex and Claude setup, processes, and result protocols |
| `internal/{gateway,broker,egress}` | Policy enforcement for model requests, named data operations, and outbound destinations |

Runtime providers share the neutral protocol and operate independently. Application packages depend on that protocol and the controller client. [Go architecture tests](../../../../internal/architecture/dependencies_test.go) enforce the import rules.

## Independent frontend features

`dashboard/src/app` owns bootstrap, routing, and the shell. It loads feature screens on demand. Each feature keeps its API client and query keys beside its views. To share a query, import the feature's API module. Shared components and HTTP utilities have no feature dependencies.

The dashboard package `dashboard/src/features/project-plans` owns the London Weather starter, file import and export. Its starter JSON uses the same format as a downloaded plan. The control plane accepts [generic project plans](../architecture/contracts.md#project-plans).

The browser owns navigation, presentation, and local drafts. The backend selects and starts the personal Project Agent for the current user and project. See the [frontend development guide](frontend.md) for browser contracts and tests.

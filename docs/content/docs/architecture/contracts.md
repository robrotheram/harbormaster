+++
title = "Service contracts"
aliases = ["/docs/contracts/"]
+++

These excerpts describe selected routes. Check the Go implementation and route tests for current authorization and complete fields. JSON uses snake_case. The Go module is `agent-workbench`.

## Control API

The local CLI uses the control token as an Authorization bearer. Project credentials and signed hosted human claims can use the routes allowed by their scope. The control plane exposes a separate authenticated read listener for dashboard snapshots.

| Request | Contract |
| --- | --- |
| `GET /healthz` | Returns public liveness status as `{"status":"ok"}`. |
| `GET /v1/workspaces` | Returns `{"items":[Workspace]}` for the request's scope. |
| `GET /v1/workspaces/{id}` | Returns a workspace with its current observed state when available. |
| `POST /v1/workspaces` | Send only `project_id` and `project_agent: true` to get or create the project’s default worker without starting it. For a separate worker, send `project_id`, `idempotency_key`, and optional `name`, `parent_id`, and `branch`. Branching requires an idle source and a new branch name. Returns a workspace with HTTP 201 or HTTP 200 on replay. |
| `POST /v1/workspaces/{id}/start` | Accepts `idempotency_key`. Applies the selected connection profiles and waits for readiness within the startup deadline. Returns a workspace. |
| `POST /v1/workspaces/{id}/stop` | Accepts `idempotency_key`. Returns a workspace and keeps its storage. Busy workers and workers with unknown activity reject a normal stop. |
| `POST /v1/workspaces/{id}/tasks` | Accepts `instruction`, `idempotency_key`, and optional `provider`. Starts the worker if needed and returns task metadata. |
| `GET /v1/workspaces/{id}/tasks/{task_id}` | Returns task metadata. |
| `GET /v1/workspaces/{id}/tasks/{task_id}/result` | Takes a byte `offset` and `limit`. Returns `task_id`, `state`, `content`, and `next_offset`. A `next_offset` of `-1` marks the end of the current result. |
| `POST /v1/workspaces/{id}/tasks/{task_id}/cancel` | Accepts `idempotency_key`. Requests cancellation and returns task metadata. |
| `GET /v1/usage` | Returns allocation totals, resource quotas and `running_worker_soft_limit` for the request's scope. |

Task instructions are limited to 64 KiB. Codex and Claude workers accept the corresponding provider choice or use their configured default. Changing the provider on an already accepted task key returns a conflict.

The [Workspace and Task types](../../../../internal/shared/model.go) define the full JSON fields. Nullable resource measurements represent unknown values. `runtime_type` can be `docker`, `kata`, or `firecracker`. Kubernetes can report `WORKSPACE_UNSCHEDULABLE` in `startup_reason` while waiting for capacity. Workers store task instructions and results. The control plane mirrors task metadata and caches recorded history as described in the [history guide](../workspace-history.md).

Errors use `{code,message,retryable}`. Common codes include `INVALID_REQUEST` (400), `UNAUTHORIZED` (401), `NOT_FOUND_OR_FORBIDDEN` (404), `WORKSPACE_BUSY` and `IDEMPOTENCY_CONFLICT` (409), and `QUOTA_EXCEEDED` (429). Unavailable dependencies can return `NOT_READY`, `RUNTIME_UNAVAILABLE`, or `AGENT_PROTOCOL_UNAVAILABLE` (503).

### Project plans

`POST /v1/projects/import` requires the same authorization and project quota as `POST /v1/projects`. The dashboard sends the starter and uploaded plans through this route. The separate **Add sample project** action sets `first_project_only: true` alongside `plan`. If the caller already has a visible project, a new request returns 409 (`PROJECT_ALREADY_EXISTS`). Retrying a successful request with the original key still returns the created project. Clients that previously sent `sample: true` to project creation should send the [starter file](../../../../dashboard/src/features/project-plans/london-weather.json) as `plan` instead.

```json
{
  "idempotency_key": "release-plan-1",
  "plan": {
    "version": 1,
    "name": "Release",
    "tasks": [
      {"title": "Test the release", "description": "", "kind": "software", "priority": "high", "dependencies": []},
      {"title": "Publish", "description": "", "kind": "software", "priority": "normal", "dependencies": [{"task": 1, "mode": "decision"}]}
    ]
  }
}
```

A downloaded file contains the `plan` object alone. Dependencies use one-based task positions and a mode of `related`, `decision` or `integrated`. A task can refer to a later task. Self-links, duplicate links and out-of-range references are invalid. Each plan contains 1–200 tasks, with at most 32 dependencies per task. The API accepts up to 1 MiB including the request envelope.

The project and planned tickets commit together with new IDs. Success returns the project with status 201. Repeating the same request returns 200 without replacing edited tasks. Reusing the key for a different plan returns 409. The dashboard builds exports from the caller’s paginated `GET /v1/board` results.

### Worker soft limits

Platform administrators use `/v1/worker-limit`. Project administrators use `/v1/projects/{id}/worker-limit`. GET returns `running` (including pending reservations) and `soft_limit`. POST accepts `{"soft_limit": 3}` and returns the updated values. Zero disables the warning for that scope.

`POST /v1/worker-limit/check` accepts `workspace_ids` and checks access to all selected workers. For a batch of starts it returns a `projects` map of project IDs to exceeded thresholds and the exceeded `global` threshold, or zero. The check makes no reservations.

### Startup readiness

`GET /v1/workspaces/{id}/start-readiness` has a five-second deadline and returns `Cache-Control: no-store`. The response contains `workspace_id`, `project_id`, `checked_at`, `can_start`, and `checks`. Every check has `id`, `label`, `status`, and `message`, plus an optional `code`. Status is `passed`, `warning`, `blocked`, or `unknown`. A `warning` leaves `can_start` unchanged.

The endpoint checks the worker state, runtime capabilities, resources, network policy, branch support, and quota. The check creates no reservation or compute. The start request repeats admission under the quota lock. An incompatible capability contract returns `RUNTIME_CAPABILITIES_INCOMPATIBLE` on start.

## Dashboard

The dashboard proxies same-origin `GET /dashboard-api/v1/snapshot` to the control plane read listener on port 8081. Local mode derives a snapshot bearer from the control token. Hosted deployments supply a separate `DASHBOARD_READ_TOKEN` or `DASHBOARD_READ_TOKEN_FILE` to dashboard and control plane. Default host publication is `127.0.0.1:8080`.

The header reads `GET /dashboard-api/v1/health` through the same authenticated listener. It returns the aggregate `status` and the Harbormaster `version` to all dashboard users. A failed storage check or observed service failure produces `degraded`. Missing probe results produce `unknown` until all monitored services report `healthy`.

The snapshot reports schema version 1, the release version, generation time, and workspace, task, usage, and service observations. Observation groups report `ok`, `partial`, or `unavailable`. Service states are `healthy`, `degraded`, `unavailable`, `unknown`, or `not_configured`. The [snapshot workspace type](../../../../internal/api/snapshot.go) limits which workspace fields the response exposes.

The dashboard app at `/app/` exposes worker controls in the project's **Agents** section. Local mode requires the operator password. Hosted mode uses signed human claims for project operations. Its `/ui-api/` adapter permits profile/workspace listing, creation, start/stop, desktop pairing and bounded file handoffs. Browser mutations require JSON, a custom request header and matching Origin. The dashboard forwards authorized operations to the control plane.

Open T3 mints a one-use, one-minute connection ticket after workspace start. The fragment-only ticket is exchanged on that workspace's own `ws-<id>.localhost` origin for a twelve-hour host-only HttpOnly SameSite cookie. Every native HTTP/WebSocket request validates the workspace-bound cookie. The proxy chain carries native protocol 2 to the managed workspace, replacing each internal hop's authorization. No privileged native browser-session bearer or platform control credential is returned to the browser. See [interactive workspace access](../interactive-workspaces.md).

`POST /ui-api/workspaces/{id}/desktop-pair` accepts a lifecycle idempotency key, starts the workspace, then requests a fresh native T3 pairing credential. Each call mints a fresh credential even when the start key repeats. The response is `{pairing_url,expires_at}` with a fragment-only token and `Cache-Control: no-store`. Links are issued by T3 and expire according to its policy. Native `desktop-ws-<id>.localhost` requests follow a separate authenticated management path to `/v1/t3-desktop/{path...}`. The ingress overwrites `X-Workbench-Native-Authorization` with the original client Authorization header. The supervisor removes that header, restores native client authority, and never injects its browser token. T3 verifies pairing/token exchange, client credentials, DPoP and WebSocket tickets. Only matching HTTP Origins or the exact installed native renderer Origins are accepted. These routes remain loopback-only.

`POST /v1/file-handoffs` (also available through `/ui-api/file-handoffs`) takes `{source_id,source_path,destination_id,destination_path}`. The caller must own both workers in the same project. Both workers must be running, ready, and idle. The API checks ownership before reading either worker. The source file is read through confined `POST /v1/files/read`; the destination uses `POST /v1/files/write-new`. Content is base64-encoded JSON internally, bounded to 1 MiB, and never persisted by platform services. Writes stage a complete file and publish it with an exclusive hard link; existing paths return `DESTINATION_EXISTS`. Project-relative paths exclude `work-requests/`, Git metadata, and reserved credential paths. A successful handoff returns HTTP 201 `{copied:true,bytes}`. Handoffs do not have exactly-once retry semantics; a lost response requires checking the destination before retrying.

### Harbor desktop sign-in

Harbor uses the hosted dashboard origin with [WorkOS or OAuth2 Proxy](../authkit.md) and the dashboard human signing key. Local operator Basic authentication is unchanged. The [desktop contract fixture](../../../../internal/dashboard/testdata/desktop-auth.json) contains synthetic request and response examples. The dashboard contract test checks it against the handler.

Except for binary dataset uploads, send each desktop POST as JSON with `Content-Type: application/json`, `X-Workbench-Request: 1` and `Origin` equal to the dashboard origin, including any non-default port. Use HTTPS for hosted access. Never send browser cookies, follow redirects with credentials or put credentials in URLs or logs. Keep codes and access tokens in memory. Harbor saves the rotating refresh token in the operating system credential store.

1. Send `POST /auth/desktop/start` with `{}`. A 200 response contains `{"device_code":"…","user_code":"ABCD-2345","expires_in":300,"interval":3}`. Times are in seconds. Keep the device code private and display the user code.
2. Open `/auth/desktop` without parameters in the system browser. If prompted, sign in through `/auth/login` in a new tab, then return and reload. Check the account, enter the code from your own desktop and choose **Approve access** or **Deny**. Approval includes conversations, workspaces, workers and shared datasets using the signed-in account’s project permissions. The browser sends `decision` as `manage` or `deny`. The dashboard rejects `approve` from older pages that offered only read access. The browser submits a same-origin JSON POST with the application request header. The server checks the signed-in account and consumes the code once.
3. Poll `POST /auth/desktop/token` with `{"device_code":"…"}` at the returned interval until expiry. A 202 means pending. Stop on 410 for denied, expired, unknown or already collected codes. Both responses have empty bodies. On 200, read `{"access_token":"…","refresh_token":"…","expires_in":900,"conversations":true,"management":true,"review_outputs":true,"user":{"name":"…","email":"…","id":"…"}}`. Only one poll can collect the token. Start again if the response is lost.
4. Send `Authorization: Bearer <access_token>` only on the approved dashboard routes below and on `POST /auth/desktop/logout` with `{}`. Logout revokes that token and returns 204. Discard it on logout, expiry or 401. Closing the app preserves the sign-in.

The approval page sends `"remember":true` with `manage`. Harbor resumes the session automatically at launch. If the dashboard is unreachable, Harbor can show the saved account’s cached tickets and documents read-only. An authentication rejection clears local access. For compatibility with older pages, an explicit `false` returns a memory-only `session_refresh_token` and omitting `remember` grants only 15 minutes of access without renewal.

Before access expires, POST either renewal credential as `{"refresh_token":"…"}` to `/auth/desktop/token` with the same required headers and no bearer. Replace the credential in the same storage on every successful exchange. Both previous credentials stop working immediately. Approval lasts up to 30 days and does not extend on renewal. A dashboard restart, sign-out, revoked grant or 401 requires a fresh approval. A refresh token cannot authorize project reads.

| GET path | Query |
| --- | --- |
| `/ui-api/projects` | None |
| `/ui-api/board` | Required `project_id`, optional `after` |
| `/ui-api/projects/{id}/files` | Required `view=tree`, optional `after` |
| `/ui-api/projects/{id}/file-versions/{version}/content` | None |
| `/ui-api/projects/{id}/design-room` | None |

Omit `after` on the first request. Pass the previous page's non-empty `next` value as one URL-encoded query parameter. Responses follow the normal dashboard API. The dashboard replaces the bearer with a signed claim for the approving user. The control plane checks current project access on each read. The token response includes `"conversations":true` on exchange and renewal.

The same approval covers these existing web app routes under `/ui-api`. The control plane enforces project membership, chat ownership and controller checks. The [work conversation contract](#work-conversations) defines the request and response bodies.

| Method and path | Desktop scope |
| --- | --- |
| GET `/workspaces`, `/work-items` | Required `project_id`. Work items also accept a work ID as `after`. |
| GET `/work-items/{id}/instruction` | Required `project_id` and `revision=first` for a private title. |
| GET `/work-items/{id}/attempts` | Required `project_id`. |
| GET `/work-items/{id}/attempts/{attempt}/history` and `/history/events` on the same attempt | Required `project_id` and nonnegative `after` sequence. Resume from the last validated record. |
| GET `/workspaces/{id}/models` | Worker model catalog. |
| POST `/workspaces/{id}/start` | Start with an idempotency key. The dashboard issues no console ticket to a desktop bearer. |
| POST `/work-items` | Software draft with a required project and idempotency key, optional worker ID and optional text-only `first_prompt`. |
| POST `/work-items/{id}/archive` | Set `archived` to true or false for an owned thread. Requires `project_id`. |
| POST `/work-items/{id}/continue` | Text prompt, project, expected attempt and idempotency key, with optional model selection, presentation, screenshots and file attachments. |

Conversation POSTs require the same origin, JSON content type and application header as the desktop exchange. Keep chat responses out of the reader cache. Console access, pairing, arbitrary file handoffs, administrative mutations and extra query parameters remain outside desktop access.

Standard approval returns `"management":true` on exchange and renewal. Older pages that send `connect` retain conversation access without management. Treat a missing field as false. Sign in again on the updated page to enable management. The routes below use the same human identity and control-plane checks as the web app. A request outside the granted scope returns 403 with `DESKTOP_SCOPE`.

| Method and path under `/ui-api` | Management scope |
| --- | --- |
| GET `/workspaces` | Include `templates=1` alongside `project_id` to list templates. |
| GET `/connection-profiles`, `/workspaces/{id}/start-readiness` | List available network profiles or check whether the worker can start. |
| POST `/workspaces`, `/workspaces/{id}/stop`, `/workspaces/{id}/update` | Create, stop or update a worker with an idempotency key. |
| POST `/workspaces/{id}/settings`, `/workspaces/{id}/update-preference`, `/workspaces/{id}/delete` | Change idle timeout and networking, toggle updates, or delete with a matching `confirm_id`. |
| POST `/work-items`, `/work-items/{id}/profile` | Create empty desktop or data-science drafts, or change the profile with the expected profile and attempt ID. |
| GET and POST `/projects/{id}/build-spaces` | List, name or attach owned conversations to private workspaces. |
| GET `/work-items/{id}/attempts/{attempt}/changes` | Read retained changes with `project_id`. |
| GET `/work-items/{id}/artifacts/{artifact}/content` | Read a saved output with `project_id`. |
| GET and POST `/work-items/{id}/files` | List checkout paths or inspect one file with `{"path":"report.md"}`. Requires `project_id`. |
| GET `/workspaces/{id}/analysis/artifacts` and `/workspaces/{id}/analysis/artifacts/{visual}` | List visualizations or inspect a specification with `project_id`. |
| POST `/workspaces/{id}/analysis/artifacts/{visual}/data` | Read a visualization overview with `{}` or a table with `{"limit":50}`. Requires `project_id`. |
| POST `/projects/{id}/checkouts/{work}/repository` | Read the approval preview or one patch for a specific revision. |

Exchange and renewal advertise `"review_outputs":true` for management sessions with the review, file and visualization routes. Treat a missing field as false. To read a checkout summary send `{"review":{"action":"approval-preview"}}`. To read a patch include both `version` from the summary and `path` in the same review object. Refresh the summary if the revision changes. Editing, interactive previews and review decisions stay in the browser. Keep private outputs and patches out of the reader cache.

Dataset requests use `/ui-api/projects/{id}/analysis` with `project_id` matching the path. Reading datasets can start a Project Agent. Use GET on `/datasets`, `/datasets/{dataset}/schema` and `/sources`. The optional `edit` source ID returns non-secret S3 settings. POST to `/import` to use an existing connection, `/datasets/{dataset}/preview` to page through rows or `/datasets/{dataset}/delete` to delete shared data. The desktop grant cannot create or change connections.

Stream CSV or Parquet bytes to POST `/datasets/upload` with an additional `name` query parameter, `Content-Type: application/octet-stream`, a positive content length up to 1 GiB and the usual origin and application headers.

Use one dashboard process. A restart clears all codes and sessions. Each process holds up to 256 pending requests and 256 tokens, limits starts and browser decisions, and accepts at most 102 polls per code. Back off on 429. Dashboard logout revokes that account's outstanding approvals and desktop tokens. Desktop reads do not contact the identity provider, so an external sign-out alone can leave access active until token expiry.

### Harbor reader responses

On the five project reader routes, the private `build-spaces` list and the worker and dataset lists with only a `project_id` query, send `Accept: application/vnd.harbor.reader.v1+json` for a reduced, cacheable representation. The dashboard uses the same account and project checks for local and hosted readers. Browser clients keep the existing response formats. Offline workspace lists contain private names and thread IDs. Worker and dataset lists contain inventory metadata only. Never cache dataset rows, connection credentials or imports. The project and file lists retain their pagination fields. Tickets may include a `reader` document. The design room supplies a `reader` for the report and each diagram, including a saved overview. File content returns a document directly. When rendering changes text, `source` holds the original. Binary responses set `binary` and supply a bounded image preview or an unavailable message.

A document has a `markdown` string and an optional `images` object mapping document-local names to base64-encoded PNGs. The dashboard renders Mermaid, saved diagram references within the project and workbench charts with the shared rendering bundle. It leaves unsupported figures as source. The reader loads only images in the document. The dashboard image sets `HARBOR_READER_BUNDLE` to the bundled script. Build it locally with `npm --prefix dashboard run build:reader`.

Successful responses include `ETag` and `Cache-Control: private, no-cache`. Send the previous tag as `If-None-Match` on the same route and query. The control plane checks access before the dashboard returns 304. Changes to the document, referenced design room or renderer invalidate the tag. Harbor saves reader responses in SQLite by dashboard and account. A disconnected session can display the last saved snapshot. Reconnect and revalidate to sync changes. Clear affected data on a denial, sign-out or session expiry. Never persist credentials or responses marked `no-store`.

## Project files

Project files use an indexed folder catalog in PostgreSQL and immutable objects in RustFS. Human project members and the trusted operator can access these routes through the dashboard. Project tokens, worker credentials, and the operational snapshot credential have no access.

| Route | Contract |
| --- | --- |
| `GET /v1/projects/{id}/files` | List direct children with optional `folder` and `after` parameters. Returns up to 100 entries and a `next` cursor for the same folder. |
| `POST /v1/projects/{id}/files` | Accept `path`, `idempotency_key`, and either base64 `content` or `worker_id` plus `source_path`. Reads from a running, idle worker without starting it. Omit `base_version` to create a file. Set `base_version` to replace that exact version. A stale version or path collision returns 409. |
| `GET /v1/projects/{id}/file-versions/{version}/content` | Verify length and digest, then return the immutable version as an attachment. Reads use project storage and require no worker. |
| `POST /v1/projects/{id}/files/delete` | Accept `path` and `base_version`. Remove the current file entry if its version matches. A stale or missing entry returns 409. Existing immutable versions remain readable by version ID. |

File records include a server-assigned `file_id` in addition to the immutable `version`. The ID stays the same across replacements and idempotent retries. Creating a new file at a previously deleted path starts a new identity. Folder records omit `file_id`. Continue to use the current `version` as `base_version` for replacements and deletions.

The limit is 1 MiB per file, 10,000 retained versions per project, and 1 GiB of retained file contents per project. Project files remain human-only. The existing direct file and conversation handoffs reject internet-open destinations. These checks do not establish a project-wide data-flow policy across agents, scheduling, and connectors.

## Workspace and runtime controller

Runtime management endpoints require the controller token. The Docker runtime controller owns Docker API access. Workers use a separate generation-bound bearer credential. The controller forwards requests under `/v1/workspaces/{id}/agent/...` according to the [runtime protocol route policy](../../../../internal/runtime/protocol/protocol.go). The policy includes task, history, file, artifact, and analysis endpoints.

## Gateways

The inference gateway and credential broker are separate services. Each uses port 8080 and exposes `GET /healthz`. The dedicated egress gateway handles HTTP forwarding and CONNECT.

- Inference: `POST /v1/chat/completions`, OpenAI-compatible messages/tools/model, nonstreaming response. Explicit allowlisted origin/model from file. `GATEWAY_MODE=fixture` provides visibly labeled deterministic synthetic inference. `GATEWAY_MODE=upstream` uses fixed configured HTTPS origin (no client URL). Native subscription protocol routes are separate from this endpoint.
- Broker: `POST /v1/operations/{operation}` with validated named parameters; fixture mode returns synthetic data. The policy fixes the upstream origin, operation path, and client certificate. The broker reads the certificate and key from a mounted PEM file.
- Both authenticate workspace tokens by calling trusted controller `POST /v1/grants/verify` using gateway service credential (`GATEWAY_SERVICE_TOKEN_FILE`). Request `{token,audience}` audience inference or broker. Response `{workspace_id,project_id,principal_id}` on success; fail closed on errors. Controller keeps workspace grants in memory derived from stable secret, binds to current running generation; no access when stopped. Tests may inject a verifier function. Gateways configuration may pass trusted URLs only via env/file, never request fields. Controller URL `http://runtime-controller:8080`.
- Environment: `GATEWAY_MODE`, `GATEWAY_CONFIG` (JSON policy), `CONTROLLER_URL`, `GATEWAY_SERVICE_TOKEN_FILE`; inference upstream credential `INFERENCE_API_KEY_FILE`; broker client certificate and key mounted at `/run/secrets/<name>.pem`. The operator supplies upstream credentials.

## Shared design room

The whiteboard, notes, and published documents belong to the project. Each signed-in user has a separate main conversation, named threads, forks, design briefs, and proposals. Sharing a thread ID does not grant access. A request for another user's thread returns HTTP 404.

`GET /v1/projects/{id}/design-room/threads` returns the caller's thread index in `items`, including archived threads. The index omits message bodies. A project administrator can request `/threads?audit=1` and read an indexed conversation through `/discussion?audit=1&thread=ID&before=REVISION`. The audit view includes older discussions without a known owner. Audit access is read-only.

Project members read the current Mermaid `source` and revision from `GET /v1/projects/{id}/design-room`. A full snapshot also includes `templates`, each with an ID, label, and editable source. Incremental reads omit this catalog. Publishing `{revision, source}` to the same path replaces the document if the revision still matches. A stale publish returns HTTP 409. Existing drawings expose a flowchart projection until a member publishes Mermaid.

Design questions and drafts use the Project Agent when `workspace_id` is empty. They start the selected worker on demand and require project isolation. Post the room revision, optional worker selection and optional drafting instruction in `question` to `/v1/projects/{id}/design-room/draft-document`. The response contains Markdown and the document’s base revision. Drafting does not change the room. Publish a reviewed draft through the existing report route with that base revision.

The original diagram is the overview and uses the empty diagram ID. Full and changed snapshots also include named `diagrams` with `id`, `title`, and Mermaid `source`. Post `{revision,new_diagram_title}` to create a named diagram. Include `source` to save its Mermaid content in the same revision. Post `{revision,diagram_id,source}` to edit one. Post `{revision,diagram_id,rename_diagram}` with the new name to rename a diagram. The overview title is returned as `overview_title`. The room revision protects these operations. Include `diagram_id` with notes, laser events, and assistant requests to target a named view. An assistant turn records its target and any newly created diagram IDs in the same transaction as its board edits.

Post `{revision,diagram_id}` to `/v1/projects/{id}/design-room/delete-diagram` to delete a diagram and its pinned notes. Use the explicit ID `overview` to delete the original drawing. An empty `overview_title` in the snapshot means the original drawing was deleted. New diagrams receive fresh IDs. A stale revision or missing diagram returns 409.

The `/live` WebSocket sends a connection count when room membership or the shared revision changes. Clients fetch the authorized snapshot on notification and reconnect. A room counts open connections, including multiple tabs. Clients opting in with `/live?presence=1` may send `{type:"laser",point:{x,y}}` with an optional hex `color`, or `point:null` to release. A pointer without a valid color uses the default red. Pointer coordinates are normalized to the diagram or the board and may name a diagram element. The control-plane instance relays them to other opted-in connections for that project. Pointers are ephemeral.

The room snapshot includes saved overview `notes` and named-view `diagram_notes` on both full and incremental reads. Posting `{id,version:0,point,text}` to `/notes` adds a note. The arrow ends at `point`. An optional `label_point` positions the note independently and can be updated with the note’s version. A label point positions the center of the paper by default. With `from_corner:true`, the paper extends from that point toward the inside of the board. The optional `color` is an RGB hex string such as `#438bc7`, with an optional alpha byte for paper opacity (`#438bc780`). New notes default to yellow (`#f3c969`). Updates can include any combination of `text`, `point`, `label_point`, and `color`. Omitted fields keep their saved values. Use the current version to retarget an arrow, edit text, or set `remove:true`. Stale note writes return HTTP 409. Each note has its own version independent of the diagram revision. Posting `{message}` to `/discussion` appends a message to the caller's selected thread. The `/ask` and `/approve` actions accept `board_format: "mermaid"` and optional focus IDs. An assistant source revision and its conversation reply commit together.

The caller's main conversation uses an empty thread ID. To create a named conversation, post `{id,title}` to `/v1/projects/{id}/design-room/threads`. Reuse the same client-generated ID and payload to retry. To fork at a specific exchange, also send `parent_id` and the inclusive `fork_revision`. The exchange must belong to the parent’s visible history. Omit the title to let the first exchange name the thread. The room snapshot lists threads and their current display titles in `threads`. Post `{id,previous_title,title}` to `/v1/projects/{id}/design-room/rename-thread` to rename a thread. A stale previous title returns HTTP 409. Pass `?thread=ID` when reading the snapshot or paging through `/discussion`. Pass `thread_id` on assistant requests, human messages, and replies to existing proposals. The selected thread determines the history and brief. Whiteboards, published documents, and the project task board remain shared.

To open a private feature conversation, post `{id,feature_id}` to the same threads endpoint. Supply a new client-generated thread ID and a feature from this project. Omit the title and fork fields. Use the returned `id`, which can differ from the proposed ID. Concurrent requests from one user return the same thread. Other users get independent threads. The response, room snapshot and thread index include `feature_id` for the linked thread. Its initial title comes from the feature. Renaming it only changes the thread title. Archiving preserves the association and deletion releases it. Forks have no live feature association.

For each assistant request on a linked thread, the server adds a bounded summary of the current shared brief, public task titles and states, the caller’s roles and any available candidate check. It excludes other conversations and private instructions. Ordinary feature discussion discards proposed diagram mutations. An explicit whiteboard edit requires `edit_board: true`. Feature decisions still use the project features endpoint.

Post `{id,state,revision}` to `/v1/projects/{id}/design-room/thread-state` to archive, restore, or delete a thread. Valid states are `archived`, `active`, and `deleted`. A stale room revision returns HTTP 409. Archived threads have `archived: true` in the snapshot. Deleted threads return HTTP 404 on snapshot reads. Forks retain their inherited exchanges. An explicit empty `id` archives or deletes the main conversation and advances `main_generation` to the new revision. Archiving main gives its history a new thread ID. A personal pin on the main conversation follows the archived thread. Deleting a thread removes its pin.

The design room snapshot includes the caller's proposals, attributed comments, and links to created tickets in `tickets`. Clients can also read these records from `GET /v1/projects/{id}/design-room/tickets` in the `items` field. Earlier exchanges can include proposal IDs in `suggested_tasks`.

Post `{id, version, title, description, section}` to `/save-proposal`. Use a client-generated ID with version zero to save a new private proposal, or the current proposal version to edit it. Post `{id, comment_id, text}` to `/ticket-comment` to add a comment. Reuse the same comment ID on retry. Room history and `/discussion` include comments at their original revision with a `reply_to_task` reference containing the proposal ID and title. Post `{id, version}` to `/create-ticket` to create a shared planned task from the reviewed version. Only the proposal owner sees the link back to the private conversation. Repeating the promotion returns the same `work_id`. Each change notifies connected clients.

## MCP

Separate Go binary with official pinned Go SDK, Streamable HTTP `/mcp` and health route. Environment `CONTROLPLANE_URL=http://controlplane:8080`, `MCP_EXCHANGE_TOKEN_FILE` (control-plane credential exchange), `MCP_ALLOWED_HOSTS` default localhost,127.0.0.1,mcp. MCP forwards a fixed set of operations and checks the request Host and Origin. It requires authentication in local and hosted deployments. Long-running tools return application task IDs. See the [project MCP guide](../project-workbench.md).

## Docker task templates

`GET /v1/workspaces?project_id=<project>&templates=1` returns the configured `task_templates` for worker creation. For a standalone worker, send `agent_kind: "codex"` (the task worker protocol) with `template_id: "codex-task-v1"` or `template_id: "claude-task-v1"` to `POST /v1/workspaces`. The template selects the provider. The Docker controller starts both templates from the same administrator-configured image and mounts only the selected provider’s cache. The regular development template continues to support both providers and T3. See [worker selection](../operations/_index.md#choose-a-lightweight-worker).

## Native T3 workspace process

Interactive containers run a pinned native T3 server/client bundle beside the Go workspace supervisor. Readiness includes native session creation and a valid protocol-2 shell snapshot. Activity combines native T3 active/background thread state with process observation. Idle T3, resource-monitor, Codex app-server and local MCP protocol processes are recognized individually; arbitrary terminals/commands still block idle-stop. A native T3 failure reports unknown activity and blocks automatic stopping.

Only the stale `userdata/server-runtime.json` process-discovery record is removed at container startup; environment identity, SQLite files and native sessions are retained. Docker branch seeding freezes an idle source, copies up to 256 MiB from `/data/files`, and resumes the source. The target starts after the completion marker is present. The parent's task data and native T3 databases stay on the source.

If the Docker controller loses contact with a running worker after a redeploy, the control plane reapplies the worker’s saved connection policy and calls `POST /v1/workspaces/{id}/reconcile-network`. The controller reattaches the platform services to the worker’s private network. The next successful activity check restores the worker’s readiness. An idempotent start of an already-ready workspace also reconciles its network attachments.

## Workspace settings

`POST /v1/workspaces/{id}/settings` accepts `idle_timeout_minutes` (0 or an
integer from 5 to 1440) and one of `connection_profile_id`,
`connection_profile_ids` or an administrator-supplied inline `connections` policy.
Inline policies use mode `blocked`, `allowlist`, or `open`.
Only allowlist mode accepts destinations, up to 64 exact lowercase `host:port`
entries. Changing into or out of open mode on a running workspace returns
`STOP_WORKSPACE_FIRST` before saving. Project
authorization applies before observation or mutation. Zero disables automatic
shutdown; omitted metadata uses the 60-minute deployment default. An explicit
open/start renews `last_opened_at`; polling does not. Transition from BUSY to READY
begins a full idle interval. Unknown activity always blocks shutdown.

The trusted controller accepts `POST /v1/workspaces/{id}/network-policy` with
`{connections:{mode,destinations}}` using its management credential only. Its policy is
bound to the observed container generation and defaults to deny after restart.
An `egress` grant is issued/verified only for an enabled, running generation.
The dedicated egress service accepts HTTP and CONNECT only to destinations in the workspace policy;
DNS resolution and public-address validation happen there. The supervisor exposes
a credential-free loopback proxy to native tools and injects its workspace grant
on the internal hop. Active
tunnels revalidate authority every five seconds with a five-second verifier
timeout. Destination approval covers the encrypted host, not HTTP paths.

## Global connection profiles

`GET /v1/connection-profiles` returns `{items:[{id,name,description,policy,
revision,updated_at}]}`. The authenticated local operator can create profiles via
`POST /v1/connection-profiles` (revision 0) and edit via
`POST /v1/connection-profiles/{id}` (expected current revision). Stale edits return
`PROFILE_REVISION_CONFLICT`; project credentials cannot mutate global profiles.
`POST /v1/connection-profiles/{id}/delete` removes a profile with an expected
`revision` in the JSON body. A stale or missing profile returns
`PROFILE_REVISION_CONFLICT` (409). Profiles referenced by workspace settings
return `CONNECTION_PROFILE_IN_USE` (409). Select another profile in
those settings first. Deleted built-in profiles are not seeded again on restart.
Names are bounded to 80 bytes, descriptions to 500, policies use existing rules.

Profiles persist in PostgreSQL metadata, seeded once without replacing edits.
The package registry migration updates only the original, unedited revision
of Development allowlist. It leaves deleted profiles and worker snapshots alone.

Workspace creation and settings accept either `connection_profile_id` or
`connection_profile_ids`, an array of up to 32 distinct IDs. Order does not
affect creation retries. Only allowlists can be combined. The union can contain
up to 120 distinct destinations. Unknown IDs, duplicates, incompatible modes
and oversized selections return `INVALID_CONNECTION_PROFILE` (400).

A single selection retains `connection_profile_id` and `connection_profile_revision`.
Multiple selections store sorted `connection_profile_ids` and a
`connection_profile_revisions` map keyed by ID. Both forms store a single applied
`connections` snapshot. A failed resolution leaves the previous snapshot intact.
Explicit starts/opens or saving workspace settings resolve the latest version.
Internal access to a running workspace retains its snapshot. A cold start
resolves the current policy. Desired direct-network changes on running
workspaces are refused without overwriting the applied snapshot. Workspace-local
connections detach all global references. Profile configuration contains no
workspace data, conversation content or credential material.

## Application and runtime compatibility

Task status and result polling do not renew `last_opened_at`. For compatibility,
a cold task read can wake stopped compute to access its private task database;
this availability operation does not count as an explicit user-open. An explicit
start/open renews the idle interval. Unknown or unavailable
activity remains conservative and blocks automatic stop.

Runtime `GET /v1/capabilities` returns a flat typed capability object including
`schema_version`, `backend`, `id`, `version`, `agent_kinds`, `network_modes`,
`branch_seed`, `private_homes`, `isolation_status`, `network_status`, and
`resources:{cpu_cores,memory_bytes}`. The internal start specification carries
the reserved resource limits; an incompatible template returns
`RESOURCE_LIMIT_UNAVAILABLE` before allocation. Empty
`network_modes` means no network policy is currently supported, not implicit
permission to bypass policy. The control plane rejects unsupported startup
policies before allocating compute. The Kubernetes adapter checks installed network policy. Verified isolation still requires live deployment acceptance.

Controller workspace forwarding validates queries by endpoint. History requests
on `GET /v1/tasks` accept the bounded history selector, paging cursors, ordering,
episode and limit. Task result requests accept nonnegative offset/limit only.
Arbitrary or repeated query fields are rejected consistently by every backend.

See [coordination and recovery](_index.md#coordination-and-recovery) for schema migration, scheduling, and retry behavior.

T3 and native Codex and Claude workers use fixed file and Git MCP servers. The runtime start specification accepts no caller-selected tool list.
Existing workspace/home ownership and legacy private storage paths are retained.

## Schedule management

### Scheduled delivery

![The scheduler records a due run and advances its trigger in one PostgreSQL transaction. It starts the worker if needed and submits a file task. If the acknowledgement is lost, it repeats the same key and records the original task ID returned by the worker.](diagrams/scheduled-delivery.svg)

Each occurrence has a deterministic run ID. The scheduler sends `schedule:<run ID>` as the acceptance key through the runtime controller. The worker commits its task and receipt before execution. That receipt lets the scheduler recover the original task ID after a lost response. Once the scheduler records the task ID, it polls the task to update the run state.

### Update and delete

The [schedule guide](../project-workbench.md#schedule-work) describes the HTTP and MCP entry points. `POST /v1/schedules/{id}/update` accepts the creation fields,
`revision` (legacy records start at 0), and `idempotency_key`. Project ownership
and the replacement worker are checked. Edits preserve enabled state and history;
changing timing resets the next occurrence. Identical retries do not rewind the
trigger. Stale edits return `SCHEDULE_REVISION_CONFLICT`; edits with unfinished
runs return `SCHEDULE_HAS_UNFINISHED_RUNS` so accepted instructions cannot change.

`POST /v1/schedules/{id}/delete` accepts `revision` and `idempotency_key`. It hides
and disables the schedule and atomically cancels runs not yet dispatched. Accepted
or uncertain dispatches continue under their original identity, including tasks
queued inside a worker. History and schedule metadata remain for observation;
repeated deletion succeeds. Deleted schedules cannot be re-enabled or run manually.
Enable/run-now reject a missing worker with `SCHEDULE_WORKSPACE_UNAVAILABLE`;
disabling, editing to a replacement worker, and deletion remain available. The
same-origin UI proxy permits only the exact POST update/delete routes.

## Personal workspaces

`GET /v1/projects/{id}/build-spaces` returns the caller's private groups of threads in `items`. A group can contain threads with `software`, `desktop` and `data-science` profiles. Each group contains `id`, `name`, and `work_ids`. The human identity or local operator and project determine the list. Project credentials have no access. A group ID is independent of the runtime worker's `workspace_id`.

POST to the same path to update a group. The response contains the updated group.

| Body | Effect |
| --- | --- |
| `{id, name, work}` | Create a group with a client-generated ID and attach the caller's thread. Retrying preserves any later rename. |
| `{id, work}` | Attach a thread to an existing group. Repeating the same attachment succeeds. A different group for that thread returns HTTP 409 with `BUILD_SPACE_CONFLICT`. |
| `{id, name}` | Rename an existing group. The trimmed name must contain 1 to 100 Unicode characters and no control characters. |

The first attached thread determines the worker for subsequent threads. Adding a thread from another worker or explicitly moving a grouped conversation to another worker returns HTTP 409 with `BUILD_SPACE_WORKER_CONFLICT`. The Project Agent can still be replaced. Older groups that span workers keep their existing threads and use the earliest created thread still controlled by the caller for new agents.

The server checks current thread ownership on reads and writes. After a handoff, the thread disappears from the former controller's list. The new controller does not inherit the group name.

**Start building** creates a thread with `empty_thread: true` and the selected profile, then attaches it to the group. For a standalone workspace, **Create workspace** defaults the name to **New workspace** and opens the empty chat. This step requires no model selection and creates no run. The first message goes to `/v1/work-items/{id}/continue` when the user sends it.

**Add agent** and feature **Build** actions send the first request through `/continue` as part of the launch. When launched from a feature, the dashboard uses `software` and sends `action: "link"` with the task ID in `work` before dispatch. A failed attachment or link leaves the draft available for retry.

## Work conversations

`GET /v1/work-items?project_id=ID` and `GET /v1/board?project_id=ID` return up to 200 entries in work ID order. If the response includes `next`, pass it as `after` with the same project ID. Each item or attempt can carry `chat_access`. The value `owner` allows the caller's private conversation. The value `outputs` limits the response to shared work and review data. Check each attempt separately because the controller can change. A task's shared outputs include its project worktree, published artifacts, and review discussion. An unstarted conversation without a published board task is visible only to its owner.

`GET /v1/work-items/{id}?project_id=ID` returns `can_browse_files` for the current caller. Use it to decide whether to list or open live files through `/v1/work-items/{id}/files`. A conversation owner can review recorded changes and saved outputs even when the original worker has no recorded owner and `can_browse_files` is false. The files endpoint checks access on every request.

Project administrators can use `GET /v1/projects/{id}/audit-history` to inspect cached agent events. The response includes a `workers` list with each recorded worker’s ID and, where available, name and owner ID. Audit access does not grant permission to use a worker or access its private files.

`GET /v1/projects/{id}/conversation-preferences` returns `{"pins":[]}` for a user with no pins. POST `{"key":"work:work_123","pinned":true}` to the same path to pin one of the caller's threads. Replace `work_123` with the full work item ID. Use `design:THREAD_ID` for a named Design thread and `design:` for the caller's main conversation. Set `pinned` to `false` to remove a pin. Each response contains the current `pins` array. The server resolves the user from the authenticated session. Project credentials cannot read or change personal pins. The dashboard keeps unsent text in memory and sends no draft text to the preferences API.

Work creation, execution, and continuation require a worker owned by the caller. A project credential can use workers created by project credentials in that project. Only the local operator can use legacy workers with no recorded owner. Manual specification paths and requested output paths exclude `work-requests/`.

`POST /v1/board/{id}/start` accepts `project_id`, `revision`, optional `workspace_id` and agent `selection`. Omitting the worker keeps the task’s assignment or uses the Project Agent for an unassigned task. Deployments requiring explicit model selection still enforce it.

`POST /v1/work-items` with `empty_thread: true` and no worker creates a draft bound to the same Project Agent without starting compute. The worker carries `project_agent: true` in workspace listings. In shared-worker mode the local operator uses the existing shared workspace. Standalone API jobs retain their per-request allocation behaviour.

When `GET /v1/work-items` advertises `first_prompt: true`, a software draft request can include `first_prompt: {instruction, idempotency_key}`. The server creates or reopens the private draft and submits the text with the same checks and attempt response as `/continue`. The outer key identifies the draft and the nested key identifies the prompt. Reuse both after a lost response. If the prompt fails, the draft can still exist. Reuse the outer key to open it for model selection. Use separate creation and continuation requests for uploads and explicit model selection.

`GET /v1/work-items/{id}/instruction?project_id=...` reads the private saved
specification from a ready worker and verifies its digest. If the worker is unavailable, it can return a cached user message from the latest attempt. Without a cached message, it returns `HISTORY_WORKSPACE_STOPPED`. The response uses `Cache-Control: private, no-store`. The request does not start a worker.

`POST /v1/work-items/{id}/continue` accepts `{project_id,instruction,
expected_attempt_id,idempotency_key}`, plus optional `workspace_id`, `selection`, `screenshots`, `attachments` and `presentation`. A nonempty UTF-8 instruction is limited to
16,000 bytes. A draft conversation with an assigned worker uses this route for its first message. Later messages require the current attempt ID. Active work and stale attempt references return a conflict.
The response is the new attempt (202), or the already accepted attempt (200) for
an identical retry. Changing a keyed request returns `IDEMPOTENCY_CONFLICT`.

A prompt accepts up to four files total across `screenshots` and `attachments`. Each attachment contains a base name (`name`, up to 160 UTF-8 bytes) and base64 `content` (1 byte to 1 MiB decoded). The server chooses private paths under `work-requests/` on the assigned worker. Only the name and path appear in the instruction. Retry with the same bytes and request key.

On a compatible worker, a Codex follow-up resumes the previous successful turn for the same conversation, controller, worker, checkout, profile and model. The worker starts a new CLI process with the current inference grant. It keeps the native thread ID in its private home across restarts. Codex can compact long conversations. The saved requests and replies remain available separately.

Each session can advance once. An identical retry returns the existing task receipt. If the session is missing before the turn starts, the worker uses the saved history references in a fresh session. It never retries an uncertain native execution automatically. Older workers and other providers continue to use saved history. If the same controller moves to another worker, the agent can use a bounded copy of the controller's cached conversation.

A change of controller starts a fresh conversation. The new controller keeps the project worktree and shared review data. Private messages, worker-local files, and native sessions do not transfer to another person. Attempt metadata includes optional
`specification_path`, `specification_digest`, `parent_attempt_id`, and `review_state`.
Prior outputs and acceptance remain associated with their attempt. See [history caching](../workspace-history.md) for the recorded content the control plane retains.

`GET /v1/work-items/{id}/attempts/{attempt}/history/events?project_id=ID&after=0`
opens a private event stream as soon as the server accepts the attempt. A queued
attempt can connect before the worker assigns a task. The stream uses the
following named events.

| Event | Client behaviour |
| --- | --- |
| `attempt` | Bind the owner-visible attempt's `task_id` before reading history. Check the work, attempt and workspace IDs on every connection. |
| `history` | Validate the project, workspace and episode before advancing `after` to the last record sequence, including tool events. A page may also carry a transient `partial` with `episode_id`, `revision` and `content`. Replace the previous preview with the new text. Previews never advance the cursor. |
| `done` | Read the final attempt after the server drains history. A failed or cancelled dispatch can finish without a task. Older servers send an empty object, in which case read the attempts list to confirm completion. |
| `reconnect` | Reopen the stream with the last validated cursor so the dashboard can check the session again. |
| `unavailable` | Fall back to the attempt's `/history` pages and check its current state. |

Codex workers can preview tagged `final_answer` text from the main assistant response. Tool output and reasoning are excluded. Keep previews in memory only. Replace them with completed agent messages.
The worker's `run.completed`, `run.failed` and `run.cancelled` records prompt the
scheduler to reconcile that attempt. Wait for the committed terminal state
before starting another run.

`GET /v1/workspaces/{id}/history` requires worker ownership and accepts an optional validated `episode` task ID,
in addition to existing pagination cursors. Clients verify project, worker and
record episode identities before displaying content. Conversation polling uses
ascending `after` pages to retain activity across bursts, and descending `before`
pages to retrieve earlier activity. The local authenticated ingress exposes the
exact work/instruction and work/continue routes under `/ui-api`.


### Browser chart presentation

Work creation and continuation accept optional `presentation: "interactive-v1"`.
When supplied with an inline instruction, this adds the browser chart contract to
the private agent instruction. It does not change the visible user request.
Omitting the field preserves the existing instruction format; other values are
rejected. The presentation version participates in the idempotency payload.

`POST /v1/work-items/{id}/data` accepts `{project_id, attempt_id, path}` and returns
a private `FileHandoff` (`path`, base64 `content`). This is the data equivalent of
the image read route: project/workspace scope is verified, only the latest attempt
can read an unretained file, traversal and protected paths are rejected, and only
CSV/JSON files up to 256 KiB are returned. Reads use the workspace runtime; host
files and remote URLs are not accepted. The UI uses retained artifacts first for
historical versions and does not cache private contents persistently.

The `workbench-chart` Markdown fence and linked `.csv`/`.json` files are rendered
in the browser. Version 1 chart objects contain `version`, `title`, `type`, `x`,
`y`, `data`, and optional `description` and `unit`. Types are `bar`, `line`, `area`,
`scatter`, and `donut`. Rows contain finite numbers, strings or null cells. Limits
are 2,000 rows, 2–32 columns and 1–6 numeric y columns; unknown chart settings are
rejected. No executable configuration or external fetch instruction is supported.

## Project features

These endpoints require project access and a human identity or local operator. Project credentials cannot make a feature decision.

| Request | Contract |
| --- | --- |
| `POST /v1/projects/{id}/review-policy` | Project administrators send the stored value in `previous` and set `policy` to `""` for local review, `require_ci` for local review with passing linked builds or `provider` for upstream review. A stale `previous` returns HTTP 409. The legacy value `ci` behaves as local review and is valid only as a stored value or in `previous`. Sending `policy: "ci"` returns HTTP 400. |
| `GET /v1/projects/{id}/features` | Returns `review_policy` and `items` with current briefs, linked task IDs, service scope, candidate manifests, observations, history and candidate checks. |
| `POST /v1/projects/{id}/features` | Send `action: "create"` with a brief and an idempotency key. Further actions send the feature `id` and current `revision`. A stale revision or conflicting work link returns HTTP 409. |
| `GET /v1/projects/{id}/features/{feature}/reviews` | Returns the feature `revision` and `items` with request details, source checks, and a comparison with the saved candidate. A failed provider lookup reports `unavailable`. |
| `POST /v1/projects/{id}/features/{feature}/build` | A project administrator can attach one deployment record during testing. Supply `revision`, `candidate`, `app_url`, `expires_at` in RFC 3339 format, and `services`. |
| `GET /v1/projects/{id}/features/{feature}/build?candidate={number}` | Returns the recorded build after checking the expiry and current candidate in testing or accepted. |
| `GET /v1/projects/{id}/features/{feature}/source/{candidate}` | Rebuild and compare the current manifest before returning the combined ZIP. The candidate is the numeric snapshot number. |

For `action: "review_settings"`, send both complete maps keyed by project repository name. Use the empty key for the project root. The `targets` map contains local branch names. Missing entries follow the shared checkout. The `reviews` map contains a project-granted `connection_id` and a positive request `number` per linked repository. The owner can save links to display CI status. Only administrators can change targets or confirm links for required CI or provider integration. With `require_ci`, only administrators can edit confirmed links. A target change returns linked work to the building stage. Each new work attempt stores its starting targets.

A build's `services` array must match every candidate repository exactly once. Each entry has a `name`, Git `tree`, `digest` with the prefix `sha256:` and 64 lowercase hexadecimal digits, and optional `url`. App and service URLs must use HTTPS without credentials, query strings, or fragments. The server records the administrator and time. It does not contact the deployment. An expired record prevents acceptance.

For `action: "create"`, omit task fields for a draft. To link existing tasks, supply either `work` for one ID or `work_ids` for 1 to 16 distinct IDs. The server checks each task's project, controller permissions, and eligibility. The array excludes private drafts with no attempt or published board task. Closed, completed, worker-local, and nonsoftware tasks are ineligible.

The server saves the feature and all links in one transaction. A task can belong to one feature. A successful creation returns HTTP 201. Retrying with the same `idempotency_key` for that caller and project returns the existing feature with HTTP 200. Linking does not restart work or copy chat messages or workspace names into the brief.

A brief includes `title`, `example`, `risk` (`local`, `shared` or `critical`) and arrays for `services`, `test_services` and `contracts`. The owner or administrator can edit the brief, create a linked task or link an existing one. Members can record a `decision`. A `ready` request supplies the test plan in `note` and an optional HTTPS `environment`. The nominated tester supplies an observation with `accept` or `fail`. A candidate records the brief number, attempts, task versions, independent source fingerprints and resulting trees for each repository.

In local review, linked tasks can proceed directly to approval and integration when the feature has `risk: "local"`, `stage: "building"` and an empty `reviewer`. Otherwise a linked task needs an accepted candidate matching its current attempt and revision. This includes an active manual test, a named feature tester, and features with shared or critical risk.

For features in testing or accepted, the list reports `freshness` as `stale`, `conflict` or `unavailable` when the candidate needs attention. Optional `main_changes` lists repositories with `name`, `before` and `after` commit IDs. The `conflicts` array lists reviewable paths. A matching candidate can include `current_versions` for remaining tasks when another task has landed. Display checks can be cached for 30 seconds. Acceptance and source downloads check the live candidate directly, as do approval and integration when a feature test is required.

A snapshot can include bounded `evidence.files` entries with a task ID, repository, path, status, and fingerprint. When consecutive file lists are complete, the response includes `file_delta`. The `changed` entries have a new fingerprint or path. The `removed` entries no longer appear in the proposal. A proposed deletion counts as a change.

In `provider` mode, the owner or administrator sends `action: "provider_integration"` and a note after acceptance. The server reads every changed repository's merged request and checks the target branch and any recorded source head. The worker must resolve the provider's merge commit locally and match its tree to the accepted tree. The server records `snapshot.landed`, closes the linked tasks, and saves each new task's `provider_integration` receipt in one transaction. The feature enters `integrated`. This action never creates a local approval or updates a Git ref.

After local task integrations, the owner records `integrated`, `release` and `verify` separately. Each request includes a note. For a feature eligible for direct local review, `integrated` checks that every linked task is complete and has an integration receipt for its latest attempt. It saves those attempt IDs in `integrated_attempts` and keeps any earlier test snapshots in `previous` without recording a test result. Release and verification recheck those attempts. The `abandon` and `reopen` actions also retain the reason. These transitions do not publish a remote change.

## Review priorities and Trivy scans

Project administrators post `{previous, rules}` to `/v1/projects/{id}/review-priorities`. Both fields are arrays of `{repo, path, priority}`. Supply the stored `review_priorities` as `previous`, or an empty array if absent. A concurrent edit returns HTTP 409. Use `{"repo":"","path":".","priority":4}` to set a project-wide minimum across all repositories. Priorities range from 3 to 5. Up to 32 additional path rules can name a configured repository or use the empty string for a separate project root. A trailing slash selects a directory. The highest applicable minimum wins. An empty list removes the rules.

Post `{attempt, version}` to `/v1/projects/{id}/checkouts/{work_id}/security` using the latest attempt and the full approval preview version. Poll the same request while `status` is `running`. Pass `refresh: true` once to request a fresh check. The control plane shares outstanding scans and caches sanitized results in memory for ten minutes. Restarting it can require a rescan. Only the isolated project reader can scan project files with Trivy. It runs offline and mounts the shared vulnerability database read-only. A fresh scan uses the current local database and never initiates a download. The public repository endpoint rejects the internal scan action.

The response carries the requested `version`, a status of `complete`, `partial`, `unavailable` or `running`, and optional `scanner`, `skipped`, `verified` and `findings` fields. Each finding identifies a repository, rule, severity, type and change. When available, `path` matches the review file list. Secret evidence omits matched values. Only complete reports can identify files in `verified` for sharing diff excerpts. Exclude files affected by secrets on either side. No scan status changes approval or integration policy.

To reference a finding, include its `finding` ID and revision in a new discussion comment. For a finding-based change request or private continuation, pass `expected_version` with `expected_attempt_id`. A planned follow-up on `/v1/board` accepts a `review` object containing `work`, `attempt` and `version`. A changed review returns HTTP 409.

## Worktree approval and integration

Project members use `POST /v1/projects/{id}/checkouts/{work_id}/repository` with a `review` object. The work item must use project worktrees.

| Action | Required fields | Result |
| --- | --- | --- |
| `approval-preview` | None for the full change list | Returns the candidate version, changed files, conflicts and repository heads. File entries can include a repository name and optional added and deleted line counts. Include `version` and `path` to inspect one file. |
| `create` | `attempt`, `path`, `message` | Creates a text file at an unused path. Omit `version`. |
| `edit` | `attempt`, `path`, `version`, `message` | Replaces an existing UTF-8 text file up to 1 MiB. Unchanged content returns HTTP 409. |
| `delete` | `attempt`, `path`, `version` | Removes a regular file up to 16 MiB, including a binary file. Omit `message`. |
| `approve` | `attempt`, `version` | Records the eligible human reviewer's decision after a read-only preview. The optional `message` records an observation. The work stays in `awaiting_review`. |
| `integrate` | `attempt`, `version` | The controller merges the approved candidate into its selected local branches. The optional `message` supplies the commit message. Success marks the work `completed`. |

Only the task controller can use `create`, `edit`, or `delete` on the latest attempt in `awaiting_review` or `changes_requested`. Use a worktree-relative `path`. For `create` and `edit`, supply the complete UTF-8 text in `message`, up to 1 MiB without NUL bytes. Use `""` for an empty file.

For `edit` and `delete`, set `version` to the lowercase hexadecimal SHA-256 digest of the original file bytes. A stale file digest or an existing `create` destination returns HTTP 409. On success, `review.version` identifies the bytes written or deleted. The task loses its approval and returns to `awaiting_review` on the same attempt without starting another run.

The control plane resolves review targets from the feature. Clients cannot override them on a checkout request. In `provider` mode, local worktree approval and integration are disabled. Harbormaster does not import branch protection settings or required checks. The linked review endpoint reads up to 100 check runs and 100 commit statuses on GitHub or the head pipeline on GitLab. Local commits remain available regardless of CI status. The remote enforces its own push and merge rules.

With `require_ci`, local approval and integration each recheck every changed repository with a linked request. Direct review uses the current task and tested features use the current combined candidate. The links need administrator confirmation. Each request must be open with passing source checks and matching source commit, target branch and target commit. HTTP 409 reports `REVIEW_LINKS_UNCONFIRMED`, `REVIEW_CI_REQUIRED` or `REVIEW_CI_MISMATCH` if those conditions fail. Unlinked changes retain local review behaviour.

The current work item's `approval` includes the reviewer, time, attempt, version and repository details. Successful integration adds `integrated_at` and `integrated_by`. The attempt retains previous decisions in `approvals`. The reviewer and controller can be different people.

A task change request or a successful `create`, `edit`, or `delete` returns a linked feature in `testing` or `accepted` to `building` and preserves its history. Approval and integration check the current task version and any required feature snapshot. Integration also checks required dependencies. A changed candidate or target requires a fresh approval. The management endpoint rejects legacy merge actions. Only the authorized integration path can update a local target branch through this endpoint. To push a task branch separately, an authorized controller can use Git in the [task terminal](../reviews.md#publish-a-task-branch).

## Task review discussion

Project members can read and update a task's shared review discussion at
`/v1/projects/{id}/checkouts/{work_id}/discussion`. GET and successful POST
return `{items: [...]}` with the discussion threads and their messages.
The control plane records the authenticated author and time for each message.

- POST `{action: "comment", attempt, text}` for the latest attempt. Include the worktree review's `version` to tie a question to that candidate. To anchor a comment to a changed file, also include its `path`. An optional `line` contains one-based, inclusive `start` and `end` and a `side` of `before` or `after`.
- Include `blocking: true` on a new versioned comment to pause approval and integration. Both actions return HTTP 409 with `WORKTREE_REVIEW_BLOCKED` while any blocker on the task is open, including blockers on earlier attempts or versions.
- POST `{action: "reply", thread, text}` to add a reply and reopen the thread.
- POST `{action: "resolve", thread, text}` to resolve a blocker. The original author, project administrator or operator must provide a reason. The server appends it as a message with `resolution: true`. Ordinary threads accept `{action: "resolve", thread}`. Project members can POST `{action: "reopen", thread}` for either kind.

The discussion belongs to the project task and remains available across worker changes. These requests do not start workers. Each message is limited to 4,000 bytes. The serialized discussion is limited to 512 KiB per task.

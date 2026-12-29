# Harbormaster assistant system

The optional assistant service adds **Needs attention** to the **Today** dashboard
and saves your action order across projects. It runs as one Go process with
its own PostgreSQL database.
Today works without Hermes, a model account or running workers. The optional
[Matrix bot](#enable-the-matrix-bot) delivers the list on request in encrypted
direct chats. Free-form chat, project rooms and routines are planned.

## Enable Today actions in local Compose

Start with the [local setup](../README.md#try-it-locally). From the repository
root, add the assistant overlay to the Compose files you normally use. This
example preserves a local `compose.override.yaml` when present.

```sh
make bootstrap
export DOCKER_SOCKET_GID="$(stat -c %g /var/run/docker.sock)"
files=compose.yaml
if [ -f compose.override.yaml ]; then files="$files:compose.override.yaml"; fi
export COMPOSE_FILE="$files:assistant/compose.yaml"
docker compose up -d --build --wait assistant controlplane dashboard
```

Reload the dashboard and look for **Needs attention** on **Today**. Local sign-in
represents one operator. Hosted users have separate orders. If you have no
assigned actions the list is empty. Open a row to follow the link to its source.

Keep the same `COMPOSE_FILE` for subsequent Compose commands, including
`make down`. To disable the action list, run these commands in the same shell.
This keeps the saved order in the `assistant-data` volume.

```sh
docker compose stop assistant assistant-db
export COMPOSE_FILE="$files"
docker compose up -d --wait controlplane
```

## Enable the Matrix bot

After enabling the action list, add the Matrix overlay in the same shell.
This starts the bot in standby. You can configure it after the containers are running.

```sh
export COMPOSE_FILE="$files:assistant/compose.yaml:assistant/matrix.yaml"
docker compose up -d --build --wait assistant controlplane dashboard matrix
```

As a platform operator, open **Connections → Matrix**. Enter the public HTTPS
homeserver origin and full bot ID. For example, a bot named
`@harbormaster:example.org` may use `https://matrix.example.org`. On servers
with Matrix SSO, select **Sign in with Matrix** and sign in as the bot.
This creates a dedicated Harbormaster device. Wait for **Encrypted sync connected**.

For manual setup, enter an access token for a fresh device that has never
published encryption keys and select **Connect bot**. A chat app’s token
cannot supply its private device keys.

The control plane encrypts the token with its credential keyring. The dashboard
never shows a saved token. **Edit bot** accepts a replacement token. Changing
the bot ID or homeserver removes existing personal links. **Remove bot**
clears the saved credential and links. Revoke the token at the homeserver
if you no longer need it. The bot reloads changes automatically.

### Link your own account

In an existing encrypted two-person chat, ask “What tasks do we need to do?”
Open the bot’s link, verify your Matrix ID and select **Connect this chat**.
The bot answers the original question. Ask “Tell me about #3” for the task
description or “What needs my attention?” for Today in your saved order.
Ask “What’s blocked?” or “What’s ready for review in Demo?” to filter by
status. After a single result, ask “Is it actually running?” or “Tell me
more”. The bot recognises supported questions locally without a model call.

Ask “Create a ticket in Demo: Analyse squirrel sightings” to preview a
planned task. Use Matrix’s reply action on the draft and send **yes** or
**no** within ten minutes. A single accessible project can be inferred.
Use the board to edit tickets and start or cancel runs.

To replay the Hermes examples and related scenarios, run
`go test -v -count=1 ./assistant/internal/matrix -run TestHermes`.
The tests use a disposable board and a simulated Matrix server. They
capture replies before encryption without sending messages to your chat.

The overlay uses `DASHBOARD_PUBLIC_ORIGIN` for approval links. It defaults to
the local dashboard on `127.0.0.1` and `DASHBOARD_PORT` for development.
For a phone, open the link on the dashboard computer or configure an
accessible HTTPS origin. For a new invitation, open **Connections → Matrix
→ Start a new chat or use a code**, enter your Matrix ID and select **Get
link code**. Invite the bot to a new encrypted direct chat and send the
displayed command within ten minutes. Select **Disconnect Matrix** to revoke
access. The original commands still work.

The bot ignores plaintext, public rooms and rooms with a third participant.
If an invite predates the code, issue a fresh invite. If another person has
joined the room, disconnect from the dashboard and pair in a new chat.

Keep the assistant database and `.local/secrets/matrix_pickle_key` together
when backing up the device. The control plane stores the account link.
Stopping the bot preserves links. To disable Matrix while keeping Today,
stop the bot and recreate the control plane without the Matrix overlay.

```sh
docker compose stop matrix
export COMPOSE_FILE="$files:assistant/compose.yaml"
docker compose up -d --wait controlplane
```

## Why a separate service

A remote team needs its Matrix connection while its workers are stopped.
A personal conversation can span several projects, each with different members
and administrators. Putting that conversation in a project would expose it to
the [project audit view](../docs/content/docs/workspace-history.md#audit-a-project).

One Matrix process handles many linked accounts. It shares the assistant
database and has its own control plane credential. Running it separately
keeps outbound network access and device keys out of the ordering process.

## System boundaries

```mermaid
flowchart TB
    Browser[Dashboard] --> Ingress[Dashboard ingress]
    Ingress -->|Signed-in request| Control[Control plane]
    Control -->|Opaque IDs and moves| Assistant[Assistant service]
    Assistant -->|Personal order| DB[(Assistant database)]
    Bot[Matrix bot] <-->|Encrypted direct messages| Matrix[Homeserver]
    Bot -->|Linked sender and room| Control
    Bot -->|Device and sync state| DB
    Assistant -.->|Scoped operations| Control
    Assistant -.->|Optional model requests| Gateway[Inference gateway]
    Control -->|Approved work| Runtime[Runtime controller]
    Runtime --> Workers[Project workers]
```

Dotted lines show future integrations. Today uses the existing dashboard
identity and project access checks. Only the control plane calls the assistant.
The Compose overlays publish no assistant, bot or database ports.

| Owner | Decisions and data |
| --- | --- |
| Dashboard ingress | Authenticate the browser and forward allowed requests with the signed-in identity. |
| Assistant service | Save each user's order. Future responsibilities include private conversations, routines, channel bindings and delivery receipts. |
| Control plane | Determine membership, actionable work, and permitted operations. Own project facts, project audit records, ticket changes, and work attempts. |
| Inference gateway | Enforce the model policy and hold provider credentials. |
| Runtime controller and workers | Start isolated compute and perform delegated software or research work. |

The assistant has no access to platform tables, worker disks, the container
socket, or runtime management credentials. The control plane has no dependency
on assistant availability. Disabling the service leaves existing project
workflows available.

## How the features fit together

### Today

The action list on Today is private to each user. It works with
model access, Matrix, email, and calendar all disabled. The control plane
supplies current actions. Today applies the user's order without changing a
project board or another person's list.

Each row shows the action, project reference, and an icon for the type of
work. Details expand on request. Drag handles, move buttons, and arrow keys
change the order. New actions go at the end. The list has no priority labels,
generated introduction, or automatic ranking. The Matrix bot uses the same order.

## Planned features

### Personal assistant

The dashboard and a verified Matrix direct message reach the same personal
assistant. Personal memory, tasks, and routines belong to the signed-in user.
An optional morning routine can deliver Today without a model call.
Email and calendar connections are optional and private.

Project content stays at its source. A personal answer can cite work the
user can access. The service checks access again before reusing project
context. It never copies a personal conversation into a project thread.

### Project assistant

A project administrator can enable a shared assistant. The dashboard and a
linked Matrix room use the same project rules. In a room, the bot responds
to explicit mentions. It can look up a decision, cite a published wiki page,
or draft a ticket for confirmation. A knowledge project needs no checkout
for these operations.

For example, a team member asks the bot to file a checkout issue during
standup. The bot shows the proposed title, description, and destination.
The author confirms the draft. The control plane creates one planned ticket
and the bot replies with its link. Starting a worker requires a separate action.

### Skills and delegation

A skill describes a workflow and the tools it needs. The service checks each
tool call against the actor's permissions and the current audience. A project
skill cannot read a personal inbox. A personal skill cannot publish project
data into another project without an [approved exchange](../docs/content/docs/architecture/assistant-exchanges.md).

The first tools read Today, retrieve published sources, and propose tickets.
Later, a user can connect approved MCP tools or request a research run.
The assistant hands the selected instructions to the control plane and tracks
the returned work ID. The worker runs the code. A routine that checks for
results can send an authorised link without copying the worker's private log.

## Monorepo layout

The service shares the root Go module. Go keeps its implementation private to
`assistant/`. The [dependency tests](../internal/architecture/dependencies_test.go)
also prevent imports of platform internals by the service.

| Path | Responsibility |
| --- | --- |
| `assistant/cmd/assistant/` | Start the private HTTP listener and authenticate requests. |
| `assistant/protocol/` | Define the private order and Matrix APIs. |
| `assistant/cmd/matrix/` and `assistant/internal/matrix/` | Run encrypted Matrix sync and handle commands. |
| `internal/api/matrix.go` and `internal/store/matrix.go` | Issue single-use codes, resolve personal links and revoke access. |
| `assistant/internal/today/` | Merge current action IDs with the saved order and validate moves. |
| `assistant/internal/store/` | Own the PostgreSQL table and per-user transactions. |
| `internal/api/today.go` | Check access, derive actions and attach the permitted project details to the ordered IDs. |
| `dashboard/src/features/today/` | Render the personal list and submit moves. |

Run `go test -race ./assistant/... ./internal/api` for service and control
plane tests. With `TEST_DATABASE_URL` pointing at a disposable PostgreSQL
database, run `make postgres-check` to exercise concurrent moves and persistence.
Run `cd dashboard && npm run test:browser -- today.spec.ts` for the dashboard.

## Delivery order

1. Available now — Today in the dashboard with a separate order for each user.
2. Available now — Encrypted Matrix questions about tasks and Today, plus confirmed tickets in private chats.
   Next, add personal text chat and scheduled delivery.
3. Add project room mentions, cited knowledge answers, and confirmed ticket
   creation. Test a room membership change and a repeated confirmation.
4. Add personal routines, optional email and calendar tools, and explicit
   delegation to project workers. Keep live voice calls outside the text MVP.

The [service contracts](contracts.md) describe Today and the planned
access checks for chat and Matrix.

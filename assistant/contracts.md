# Assistant service contracts

## Today

The [assistant service](README.md) receives ordering requests from the control
plane. The dashboard uses its existing authenticated ingress. Human sessions
and the local operator can use Today. Project tokens and automation credentials
cannot. The projects response includes `today_enabled: true` when the action
list is configured for the caller. The dashboard reads personal work separately
from `GET /ui-api/today/work`, which works without the assistant. Today
responses use `Cache-Control: no-store`.

| Browser request | Control plane request | Result |
| --- | --- | --- |
| `GET /ui-api/today` | `GET /v1/today` | Return `revision` and ordered `items`. Each item includes an opaque ID, action, title, project and source identifiers. |
| `POST /ui-api/today/order` | `POST /v1/today/order` | Supply `revision`, moved `id` and the ID it should precede in `before`. Use `null` to move to the end. Return the updated list. |

The [control plane](../internal/api/today.go) derives actions from current
membership, task control, review assignments and feature state. An open review
alone gives nobody a personal assignment. Today uses stored metadata and recent
candidate checks. Opening the source rechecks access and lets the project
screen inspect the live candidate. A refresh never starts a worker.

Both requests use the private [ordering contract](protocol/) over
`POST /v1/today/order`. The control plane authenticates with a dedicated
bearer token. It sends a hashed owner ID, the complete list of eligible
IDs and an optional move. Each ID incorporates the project, task or feature
ID, and action label. Titles, transcripts, project credentials and browser
sessions stay out of the assistant database.

1. If a project read fails, stop before calling the assistant. A partial list
   could erase a user's saved order.
2. Lock the owner's row in `today_orders`. Keep surviving IDs in their saved
   order, append new ones and remove resolved or inaccessible ones.
3. Reject a move if the revision or eligible set changed, or if either ID
   disappeared. Return `409` so the dashboard can reload. Otherwise apply
   the move and increment the revision whenever the order changes.
4. The control plane verifies that the returned IDs are a permutation of
   the authorised list before returning project details. If the assistant
   is unavailable, the action list returns `503`. The dashboard still shows
   personal work and workspaces.

## Configuration

Set `ASSISTANT_URL` on the control plane to a private HTTP or HTTPS origin
without a path. Both services need the same distinct `ASSISTANT_TOKEN` of at
least 32 characters. Omit both settings to disable the action list.
The assistant requires `ASSISTANT_DATABASE_URL` for its own PostgreSQL database.
The token and database URL each support a `_FILE` suffix. The binary listens
on `127.0.0.1:8080` by default. The [Compose overlay](compose.yaml) uses
`ASSISTANT_LISTEN_ADDR=:8080` on private networks. `GET /healthz` reports
process liveness.

## Matrix direct messages

The [Matrix overlay](matrix.yaml) enables a separate bot process. The control
plane includes `matrix_enabled` in the dashboard project index to make
**Connections → Matrix** available. Account status supplies the bot ID.
Both processes need the dedicated
`MATRIX_CONTROL_TOKEN`. The bot also needs `MATRIX_PICKLE_KEY`,
`MATRIX_CONTROL_URL` and the assistant database URL.

Operators use `POST /ui-api/today/matrix/settings` to read status, save a
configuration or remove it. Writes must include the current revision. The
control plane encrypts the access token with its credential keyring, bound to
the homeserver and account. Dashboard responses omit the token. Changing
either identifier or removing the configuration clears personal links.

For Matrix SSO, the dashboard validates a single-use state value against the
current browser session and sends the returned login token with action
`login`. The control plane holds one request in memory for up to 22 seconds.
The bot collects it once on its next poll, exchanges it for a new device
at the chosen homeserver and reports the result with the request ID.
The bot rejects other accounts and attempts to log out the unintended
device. A successful exchange uses the same revision check and encrypted
storage as manual setup.

Every four seconds the Matrix process reports status and the active revision
to `POST /internal/assistant/v1/matrix/settings`. This route requires the
dedicated service credential. It returns the device token only when the
configuration has changed. The process stops its previous sync before using
the new settings. The control plane rejects commands from older revisions.
The bot accepts public HTTPS origins and refuses redirects and connections
to local or private addresses.

The dashboard calls `POST /ui-api/today/matrix` with an `action`. The
control plane resolves the signed-in user. `link` takes the expected Matrix
`sender` and returns a random code once. Only its digest is stored. A new
code replaces an outstanding code. `status` returns the linked sender,
`cancel` clears a pending code and `unlink` removes the account link.

An unlinked question about tasks, Today or a ticket draft returns an approval URL in the
encrypted chat. The control plane stores the digest, sender, room, bot
revision, event ID and structured request, including a proposed ticket title when applicable, in memory for ten minutes.
The browser reads the URL fragment, removes it before routing and calls
`preview` to show the Matrix ID. Only explicit `approve` binds that chat
to the signed-in user. The next connected bot poll resumes the question
under the new binding. A restart or lost delivery may require asking again.

The bot calls `POST /internal/assistant/v1/matrix` with its dedicated bearer
credential. The control plane accepts the exact bot, sender and room IDs.
The request cannot supply a Harbormaster user ID.

1. `invite` checks that the sender has a pending challenge. Only direct
   invitations qualify. `link` consumes the code atomically within ten minutes
   and binds one Matrix account and room to one Harbormaster account.
2. The bot accepts recent encrypted text from a device belonging to the sender.
   It checks current room state before processing and again before sending.
   Both participants must be joined. Any third membership record blocks replies.
   The bot does not perform interactive device verification.
3. `tasks` checks membership and reads visible board titles, numbers,
   descriptions, stages and work states. The bot can filter by project or
   task number. The optional `filter` selects running, progress, blocked,
   review, failed, planned or done work by execution state. Moving a card
   alone cannot confirm a run. The bot sends at most twelve results and
   includes descriptions for up to three matches. No private worker
   instructions are read.
   After a single task result or a confirmed creation, the bot keeps that
   ticket reference in memory for up to ten minutes. A follow-up from the
   same room and sender reloads the task under the original binding. An
   explicit reply must reference the bot’s last response. A new response
   replaces or clears the reference. No message text is cached for follow-ups.
   `today` resolves the stored actor, checks project access and calls the same
   ordering path as the dashboard. The bot receives the permitted fields for
   rendering. It checks the binding again after encryption and before sending.
   `unlink` removes that binding. A newly issued binding cannot authorise
   a pending reply from an earlier link.
4. The Matrix SDK persists the device and sync position in the assistant
   database. A PostgreSQL advisory lock limits sync to one process. Each
   reply uses a transaction ID derived from the command event ID. Delivery
   is on demand. If the process stops mid-command, send the command again.

### Creating a ticket from a private chat

`draft` resolves one accessible project and prepares a planned task. The
control plane keeps the latest draft per account binding in memory for ten
minutes. After encrypted delivery, `preview_sent` records the Matrix event
ID of the preview. `cancel` and `confirm` require a direct reply to that
event from the linked sender and room under the same bot revision.
Confirmation consumes the draft, rechecks project access and passes its
original fields to the dashboard’s board creation policy. The request key
comes from the original Matrix event, bot and room. Redelivery cannot
create another task in that project. Restarting the control plane clears
pending drafts. No worker starts during this exchange.

## Planned identity and audience checks for chat

The service authenticates each caller and resolves the audience before it loads
any conversation, memory, or tool. A model cannot choose the caller or audience.

| Entry point | Identity and scope |
| --- | --- |
| Dashboard | The control plane resolves the signed-in user and delegates a scoped request. The ingress checks the origin on writes. Local mode represents one operator. |
| Personal Matrix room | The user links an exact Matrix account and encrypted room through a single-use challenge in the signed-in dashboard. The bot verifies the sender, room, and participants on each exchange. Only the linked user and bot can participate. |
| Project Matrix room | An administrator binds an exact room ID to one project. Each sender must link an account. Each recipient must have current project access. Unknown participants or uncertain membership suspend project replies. |
| Scheduled delivery | A saved routine identifies its owner, allowed operation, and destination. The service checks the current binding and authorisation again immediately before delivery. |

Start with one bot account and a single active sync process per Matrix device.
Never infer a personal audience from room size. A room cannot have both a
personal binding and a project binding. Unlinking invalidates pending sends.

## Planned project operations

The control plane authenticates the service separately from the human actor.
The proposed delegation contract binds the actor, audience, operation, expiry,
and project where applicable. The control plane validates the original dashboard
identity, a revocable Matrix link registered during account pairing, or
a revocable grant for a specific scheduled operation.
A service credential alone cannot select an arbitrary user. Every project
operation checks current membership and permissions.

| Proposed operation | Scope and effect |
| --- | --- |
| Read project context | Return selected shared ticket fields, decisions, or published wiki excerpts with source links and revisions. Limit a room reply to information available to all recipients. |
| Confirm a ticket | Bind the saved draft to the author, project, conversation, revision, and expiry. Recheck access and submit the exact approved fields through the [board creation policy](../internal/api/board.go). |
| Delegate work | Require a separate request to start project work. Return a work reference. The control plane owns scheduling, quotas, worker selection, and recovery. |

Each edit invalidates the previous confirmation. The assistant records a stable
request key before submitting a confirmed draft. After a timeout it retries with
the same key and payload. Repeated Matrix events use the same receipt.
The project audit record identifies the actor, action, and resulting ticket.
Private prompts and personal memory stay out of project audit records.

## Planned model access

The [existing gateway](../internal/gateway/subscriptions.go) resolves subscriptions
using a running workspace grant. For assistant chat, the control plane issues
a distinct inference grant after checking the requested scope. The gateway
verifies that grant on a separate route. Each grant binds the actor, scope,
approved model, and expiry. Personal requests use the owner's approved account.
Project room requests
require a project-approved model account. The service never borrows a member's
personal account for a shared room.

If no eligible account exists, chat reports that model access is unavailable.
Today and its plain-text delivery continue to work. The assistant never starts a
worker to obtain a grant. It treats model output and retrieved text as proposals,
with the same permission checks as direct requests.

## Planned scheduled delivery

For scheduled messages, persist pending operations and delivery receipts.
Retries reuse the same delivery ID. Pending briefings store the routine and
occurrence IDs so a retry can fetch current actions and recheck the destination.
Restore the device state and receipts together before resuming sync.

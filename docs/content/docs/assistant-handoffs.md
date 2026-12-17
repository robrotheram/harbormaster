+++
title = "Assistant handoffs"
+++

All content is explicitly selected and private. Exchange exports live in the
source project's immutable blob store; central SQL holds references, digests,
provenance and work receipts only. No assistant receives another project's token,
memory, vault or filesystem. Human grant administration is absent from MCP.

## Setup

Create the source and destination projects. Use the project IDs returned by the API and a separate project credential for each MCP client.

With an administrator token, create and independently approve a request grant:

```sh
curl -fsS -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  "$WORKBENCH_URL/v1/project-exchanges" -d \
  '{"id":"personal-request","source":"PERSONAL_ID","destination":"TARGET_ID","operation":"work-request"}'
curl -fsS -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  "$WORKBENCH_URL/v1/project-exchanges/personal-request/approve" -d '{"project_id":"TARGET_ID"}'
```

Replace uppercase IDs first. Human administration authorizes both projects;
project credentials cannot create or approve grants. Either endpoint can be
revoked by the human admin using POST /v1/project-exchanges/{id}/revoke and
{"project_id":"ENDPOINT_ID"}. Revocation is terminal.

Place a reviewed private specification in the destination workspace. Publish only
its destination workspace_id, specification_path, specification_digest, kind and
optional artifact_paths as a selected work-request JSON body. This reference is
not permission to read source project files, and normal factory workspace
authorization still applies at the destination.

Use `exchange_publish` with the source project credential, the `personal-request` grant and a stable occurrence ID. In the destination project, use `exchange_inbox` to find the export and `exchange_submit` to create the work item. Call `work_run` with the returned work ID and a stable delivery key such as `exchange-{export ID}`.

A separate explicit summary/result grant is required to export selected status.

See the [exchange transport contract](architecture/assistant-exchanges.md) for paging, authorization, and retry behavior.

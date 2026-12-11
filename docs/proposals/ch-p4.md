# Quotas for worker metadata

Proposed for maintainer review. The worker supplies history byte counts. The control plane persists history in history_cache and observed tasks in task_metadata. The latter also contains control-plane task ownership records.

## Accounting

Enforce both a row limit and a serialized byte limit per workspace and dataset. Measure accepted UTF-8 bytes in the control plane. Bound response and record sizes before decoding. Keep worker-reported bytes as source diagnostics. Maintain local totals with each insert, replacement or deletion in the same transaction. Charge replacements by their byte delta and avoid charging duplicate history pages.

Accept a contiguous prefix of history that fits. Advance the cursor only through committed records. Mark the workspace capture-limited and back off further fetches until capacity changes. Stop admitting new worker-only observations at the cap. Preserve existing task ownership and updates that fit the budget. Record the reason for partial capture without storing rejected payloads. Keep authoritative submissions separate from worker observation capacity.

## Migration and acceptance

Backfill counters in bounded batches and alert on existing overages. Preserve existing records until operators choose a retention policy. Instrument attempted bytes, admitted bytes and rejected records by dataset. Select defaults from measured pilot workloads and approve retention and recovery behavior before enforcement.

Test concurrent pages at the boundary, oversized records, stale cursors, conflicting task owners and recovery after an interrupted backfill. Verify another workspace continues to ingest records. Disable enforcement during rollback and retain counters for the next rollout.

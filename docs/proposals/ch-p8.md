# Rate limits on authenticated mutations

Proposed for maintainer review. Login already limits attempts. Authenticated API mutations and task creation also consume shared capacity.

## Request accounting

Classify routes at registration. Charge writes to a bucket keyed by the verified principal. Charge task submission to an additional, smaller bucket. Apply policy after authentication and project authorization, before side effects. Use the same classification for dashboard and MCP requests that reach the control plane. Assign service principals separate budgets to keep background operations available. Keep existing login protection.

Store token counts and last refill time in PostgreSQL for a shared deployment. Update both buckets atomically using database time. Cap refill at the burst limit and expire idle records. Avoid logging tokens or user-supplied identities. Keep the existing single-process SQLite path available for local development.

Return HTTP 429 and a Retry-After delay in whole seconds rounded up to the next available token. Preserve the existing API error envelope. If the limiter store is unavailable, return a retriable service error before performing the write. Monitor rejected writes by route class and principal type.

## Deployment and tests

Start in report-only mode and measure normal interactive bursts and automated task submissions. Approve sustained rate, burst, administrative policy and store-failure behavior before enforcement. Test two simultaneous replicas, monotonic refill, task and generic bucket interaction, service principals and cross-project denial. Verify rejected attempts leave no task or mutation records. Restore report-only mode if a rollout blocks normal traffic.

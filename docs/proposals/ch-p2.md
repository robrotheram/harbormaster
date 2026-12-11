# Survive a control-plane or dashboard restart

Proposed for CH-P2. Approval covers the storage and rollout sequence below.

The dashboard stores sessions in a process-local map. It also generates a session seal key at startup. A second replica cannot authenticate a cookie issued by the first. A rolling deployment also overlaps schedulers, reconciliation and outstanding ticket redemptions.

## Persistence and coordination

Give the dashboard a restricted PostgreSQL role for session records. Hash the opaque browser cookie before lookup. Store the sealed provider session, subject, expiry, revocation and revision. Compare the revision when persisting a refresh, so an overlapping logout wins. Load a versioned seal key from a mounted Secret. Retain the previous key during rotation until all sessions have expired or been resealed. Keep the current CSRF and cookie checks.

Move preview and console ticket state to the owning service's store. Bind each ticket to the existing principal, target, purpose and expiry. Redeem it with an atomic delete that returns the record. Keep private worker files in the worker.

Use a Kubernetes Lease to elect one active scheduler and reconciler. Give each durable claim a generation and require it when completing the operation. An expired leader can resume after a pause. A lease alone cannot stop it from completing a stale write. Inventory process-local locks, caches, runtime-controller actions and long-lived streams before enabling replicas for each service.

## Deployment and acceptance

1. First prune revoked and expired sessions during insertion under the session locks. Test capacity with 1,024 revoked or expired entries and concurrent refresh.
2. Install the shared schema and seal key with one replica. Announce the one-time sign-in required to leave the in-memory store. Rehearse rollback to one replica using a compatible binary.
3. Enable two replicas only for services that pass failover tests. Use readiness probes, rolling updates with zero unavailable replicas and a disruption budget allowing one replica to remain available.
4. Delete the active pod during sign-in, ticket redemption, a scheduled launch and a workspace stop. Verify session continuity, single-use tickets and a single durable result for each operation. Test a stale leader after its replacement has acquired the lease.

# Docker worker volume quotas

Proposed for maintainer review. Docker workers mount a named data volume and may mount a shared project volume. A worker can exhaust the filesystem that also serves the control plane.

## Provisioning

Use a quota-capable volume driver backed by a dedicated XFS filesystem with project quotas. Require the driver to report and enforce a byte limit on each persistent volume. Assign the worker data volume to the workspace and the shared volume to the project. Charge shared storage once per project regardless of worker count. Bind owner and quota metadata when provisioning. Verify both before mounting an existing volume. Deny new starts in quota-enforced mode if enforcement cannot be verified.

Reserve host space for the control services and monitoring. Record usage, quota errors and remaining host capacity. Treat a full volume as a storage failure for that worker. Preserve the volume for operator recovery.

## Existing installations

Offer quota enforcement as an explicit Docker deployment setting. Check driver support on a disposable volume before accepting work. Stop writers and back up both volume types. Copy existing contents and permissions to bounded replacement volumes, compare a manifest and digests, then switch mounts. Retain the original data until recovery is verified. Refuse migration when current usage exceeds the target quota.

Approve the supported driver and host filesystem, the worker and project limits, and the rollout for existing volumes. On a disposable host, fill one worker volume to its limit and verify a second workspace and PostgreSQL remain writable. Repeat for the project volume, restart the controller, and rehearse rollback with stopped writers.

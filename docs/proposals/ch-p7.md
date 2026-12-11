# Scheduled backup verification

Proposed for maintainer review. A recoverable checkpoint needs metadata, workspace volumes, object versions, encryption keys and the release configuration. The operations guide requires operators to stop writers and restore these together.

## Checkpoint and drill

Assign each checkpoint an opaque ID. Record the database recovery point, volume snapshot IDs, object versions and expected digests, image digests and key versions in an access-controlled manifest. Quiesce writers across the checkpoint unless the storage operator demonstrates a consistent online capture. Keep key material in a separately controlled recovery service.

Schedule a verification job in an isolated recovery namespace. Give it read-only backup access and write access only to disposable restore targets. Restore the database, required object versions and a sampled worker volume. Start the matching binaries with scheduling, provider credentials and external task execution disabled. Verify schema compatibility, project ownership, a known project file digest and a worker-file digest. Fail the drill if a required backup or key is missing. Publish elapsed time, restore point age and pass or fail without recording user content.

Set a cleanup deadline and alert on a missed run or abandoned recovery namespace. Keep source snapshots and manifests after a failed drill. Document a manual full-volume recovery rehearsal and the operator decision needed before resuming external side effects.

## Approval

Choose the backup provider, retention period, drill cadence and recovery time and recovery point objectives. Verify the first drill on synthetic tenant data. Demonstrate a failed restore produces an alert and leaves the source backup intact before enabling the schedule.

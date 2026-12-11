+++
title = "Verify a recovery checkpoint"
+++

Run the backup verifier in a dedicated recovery namespace. Each Job restores a PostgreSQL custom-format dump into a temporary database with a private Unix socket. It compares one restored object and one sampled worker file against their recorded digests. Only the Job result, elapsed seconds and checkpoint age appear in the verification summary.

## Prepare a checkpoint

1. Quiesce metadata, project file and worker writes as described in [upgrade and recovery](_index.md#upgrade-and-recovery). Record the recovery point, release image digests, volume snapshots, key versions and object versions together.
2. Use the backup provider's restore credentials to recover the dump, object version and sampled worker snapshot to a disposable export. Keep the original snapshots read-only. Read the object and worker file from their restored versions and place them in the export as ordinary files.
3. In the same export directory, place the following files. Each identifier, digest or number occupies one line.

   | File | Contents |
   | --- | --- |
   | metadata.dump | PostgreSQL custom-format dump of the matching recovery point |
   | captured-at | Recovery-point time in Unix seconds |
   | project-id, worker-id | Project and worker IDs to verify against the restored database |
   | object-version, object-file | Project file version ID and its restored bytes |
   | worker-sha256, worker-file | Digest recorded at capture time and bytes from the restored worker volume |
   | key-version | Recovery key version recorded at capture time |

4. Expose the complete directory as `current` on the `recovery-export` PVC. If you rotate exports, switch a relative symlink atomically and retain previous targets until active Jobs finish.
5. Recover the key through your separate key service. Verify that it decrypts a canary from the checkpoint before publishing its version in the `key-version` entry of the `recovery-key-version` Secret. The Job compares version identifiers. It never needs the decryption key.

## Run and monitor the drill

1. Use a namespace with enforced network policies and no production service credentials. Install the component from `deploy/kubernetes/components/backup-drill` in that namespace. The CronJob starts suspended.
2. Create the `restore-targets` ConfigMap with `EXPECTED_SCHEMA_VERSION` for the checkpoint release, `MAX_AGE_SECONDS` for the recovery-point objective, and `MAX_RESTORE_SECONDS` for the time available for the database restore and sample verification. Subtract the time spent recovering the provider export from the total recovery-time budget. Match the verifier PostgreSQL major version to the backup.
3. Run `kubectl create job --from=cronjob/verify-backup manual-backup-drill` in the recovery namespace. Check the Job status and container summary. Confirm the export and the separate key recovery succeeded within the total recovery-time objective.
4. Run a failure drill on a disposable copy with altered object bytes. Confirm the Job fails, the on-call alert arrives and the original checkpoint remains available.
5. Configure alerts for failed Jobs, missed successful runs and overdue export cleanup. Set the schedule and deadlines for your recovery objectives. Enable the schedule after the successful restore and alert test. Retain checkpoints according to the provider retention policy.

## Rehearse full recovery

Restore all worker volumes, object versions, configuration and matching release images in an isolated environment. Disable scheduling, provider access and external execution. Verify project ownership, file digests, key recovery and the ability to read private worker data using the restored release. Measure elapsed time from provider recovery through application verification. The operator approves resuming traffic and external work after reconciling any writes made after the checkpoint.

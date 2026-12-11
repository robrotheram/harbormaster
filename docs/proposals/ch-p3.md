# Workspace admission limits

Proposed for maintainer review. The control plane defaults to four running workspaces and four CPU units. Creation also has a global limit of 100 workspaces. Existing users can exhaust a shared installation before another project submits work.

## Admission

Expose the existing global workspace, running, CPU and memory limits through control-plane configuration. Keep the shared-workspace deployment limit of one running workspace. Add separate limits for created and running workspaces per project and per user. Record the authenticated quota owner at creation. Use the recorded owner for background resumes and retries.

Reserve capacity and write the workspace or start claim in one transaction. Serialize conflicting admissions in a fixed order across global, project and owner scopes. Use the CH-K4 indexed counts for reconciliation. Count pending starts until their outcome is known. Associate each reservation with the operation ID so retries reuse it. Release running capacity after a confirmed stop and created capacity after deletion.

## Deployment

Backfill ownership from stored workspace metadata. Charge records with unknown owners to their project and the global total until an administrator assigns an owner. Report existing overages and allow stops and deletions. Reject new admissions that would increase an overage. Return the exhausted scope and limit without disclosing another tenant's usage.

First deploy metrics and configuration with current global defaults. Approve tenant limits using observed peaks, then enable enforcement. Test concurrent creation from two API replicas, failed starts, resume after restart, deleted workspaces and legacy owners on both supported databases. Disable tenant enforcement to roll back while preserving reservation records for reconciliation.

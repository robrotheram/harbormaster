+++
title = "Administrator troubleshooting guide"
linkTitle = "Troubleshooting"
+++

## Network policy unavailable after a Kubernetes worker resumes

The dashboard shows "This runtime cannot apply the requested network policy" with code `NETWORK_POLICY_UNAVAILABLE` and HTTP 503. If the error appeared after the worker resumed, check the grant-generation label on its network policy Secret.

On affected controllers, the Sandbox and grant Secret receive a new `workbench.grant-generation` label on resume. The network policy Secret can still carry the previous value or lack the label. The controller rejects the policy when the labels differ.

1. Confirm that the worker uses `blocked` or an allowlist within the project's `KUBERNETES_ALLOWLISTS_FILE`. Find the Sandbox for the affected worker ID in the intended cluster.

   ```sh
   kubectl config current-context
   kubectl get sandboxes -A -l 'workbench.workspace=YOUR_WORKER_ID'
   ```

2. Set the namespace and Sandbox name from the result. Run this block with Bash, `kubectl`, and `jq`. It checks that the Sandbox and grant Secret agree on all labels. It updates only the network Secret's grant-generation label, and only if every other label matches.

   ```bash
   namespace='YOUR_WORKER_NAMESPACE'
   sandbox='YOUR_SANDBOX_NAME'
   (
     set -euo pipefail
     metadata() {
       kubectl -n "$namespace" get "$1" -o json | jq -c '.metadata | {labels, resourceVersion}'
     }
     key='workbench.grant-generation'
     network="secret/${sandbox}-network"
     owner=$(metadata "sandbox/$sandbox")
     grant=$(metadata "secret/${sandbox}-grant")
     policy=$(metadata "$network")

     if ! jq -en --arg k "$key" --argjson s "$owner" --argjson g "$grant" --argjson p "$policy" '
       ($s.labels[$k] | type == "string" and length > 0) and
       ($s.labels == $g.labels) and
       (($s.labels | del(.[$k])) == ($p.labels | del(.[$k])))
     ' >/dev/null; then
       echo 'Ownership checks failed. Investigate the worker labels before continuing.' >&2
       exit 1
     fi
     generation=$(jq -r --arg k "$key" '.labels[$k]' <<<"$owner")
     if jq -e --arg k "$key" --arg v "$generation" '.labels[$k] == $v' <<<"$policy" >/dev/null; then
       echo 'The network Secret already has the current grant generation.'
       exit 0
     fi
     version=$(jq -er '.resourceVersion' <<<"$policy")
     kubectl -n "$namespace" label "$network" "$key=$generation" --overwrite --resource-version="$version"
   )
   ```

   If Kubernetes reports a version conflict, rerun the block to check the current labels.

3. Reopen the worker in the dashboard with its existing connection profile. Confirm that it opens and reports **Ready**. For a direct controller check, reapply the same approved policy through `POST /v1/workspaces/{id}/network-policy` and expect HTTP 200.

The label repair applies to the current grant. To prevent recurrence on the next resume, deploy a runtime controller that excludes `workbench.grant-generation` from network policy ownership checks.

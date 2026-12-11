+++
title = "Kubernetes deployment"
aliases = ["/docs/reference/deploy/kubernetes/readme/"]
+++

Harbormaster ships native Kustomize resources for Agent Sandbox and Kata.
Start with the [deployment guide](../deployment.md#install-the-kubernetes-reference-deployment). The default verified-isolation requirement blocks worker starts until the runtime can verify isolation.

| Path | Purpose |
| --- | --- |
| [`base/`](../../../../deploy/kubernetes/base) | Platform services, the Agent Sandbox controller, admission policies, default workspace bindings and core NetworkPolicies. |
| [`overlays/example/`](../../../../deploy/kubernetes/overlays/example) | A portable starting point with a placeholder HTTPS host, WorkOS sign-in and isolated workspace namespaces. |
| [`components/isolated-workers/`](../../../../deploy/kubernetes/components/isolated-workers) | Scoped provisioning for dynamically created `hm-wrk-*` worker namespaces. |
| [`components/hermes/`](../../../../deploy/kubernetes/components/hermes) | Optional dedicated Hermes MCP service. See [Hermes](../k3s-hermes.md). |
| [`infrastructure/`](../../../../deploy/kubernetes/infrastructure) | The bundled Sandbox controller and prerequisites for the separately managed Kata runtime. |

The live k3s reference overlay, host-specific Kata values, Argo CD application
and operating history live in the private [reference environment repository](https://github.com/robrotheram/harbormaster-reference).

## Configure an environment

Start from a copy of the example overlay and pin its remote base and components
to a product release tag. Replace the example HTTPS host, OAuth callback,
IngressClass and ingress controller selectors. Supply the named TLS Secret. Configure hosted dashboard access as described below. Set `KUBERNETES_RUNTIME_CLASS` to the installed Kata RuntimeClass. Set `KUBERNETES_STORAGE_CLASS` to a CSI StorageClass that supports ReadWriteOncePod. Set the
project bindings, PostgreSQL endpoint and registry credentials for the cluster.
The selected example Secret keys are listed in its Deployment patches and base
manifests.

Pin each platform image by digest using the release image inventory and Kustomize
`images`. Set `WORKSPACE_IMAGE` to the matching workspace digest in a runtime
Deployment patch. Project members can apply the approved image to each retained
worker from **Workers**. A worker with automatic image updates enabled applies
the image on its next start. The update keeps the Sandbox and its private volume.
Changes to other pod settings still require the environment’s maintenance procedure.
For Hermes, use the Hermes workspace digest for both `WORKSPACE_IMAGE` and
`KUBERNETES_HERMES_V023_APPROVED_IMAGE`, set a model, and include the MCP component.

The runtime controller reads named gateway Service ClusterIPs from the API at
startup. Restart it if a gateway Service is recreated with a new address. Existing
Sandboxes retain their pod configuration, so recover or recreate those workers
through the environment's workspace maintenance procedure after a Service IP change.
Worker DNS remains restricted. The base sets `GATEWAY_MODE=upstream` on the inference gateway and credential broker. For a synthetic installation, patch those Deployments to `fixture` and supply the fixture policies from [config](gateway-configuration.md). For upstream access, supply the corresponding policy and scoped credentials for each service.

Secrets are provisioned outside Git. Platform ingress policies allow named
service-to-service flows. Restrict any additional dashboard, database or MCP
ingress to the required source pods. Use `workbench.workspace DoesNotExist` on
core-service policy selectors so workspace policy drift checks remain independent.

## Provision Secrets

Create the platform Secrets in the `harbormaster` namespace through your secret manager. Read the rendered Deployments for any additional keys that your overlay references.

| Secret | Required values and matching credentials |
| --- | --- |
| `controlplane-secrets` | Supply `database_url`, `control_token`, and `controller_token`. For hosted dashboard and project access, supply the scoped values below. |
| `runtime-controller-secrets` | Supply `controller_token` matching the control plane, plus `grant_secret` and `gateway_service_token`. |
| `inference-gateway-secrets`, `credential-broker-secrets`, and `egress-gateway-secrets` | Supply the controller's `gateway_service_token`. For upstream inference, mount the provider API key. For broker operations, add a `<name>.pem` key for each configured client certificate and private key. |
| `inference-gateway-config` and `credential-broker-config` | Supply `inference-gateway.json` and `credential-broker.json` respectively. Include CA files if the policy needs them. |
| `egress-gateway-config` | Create the Secret if the Deployment retains the base volume reference. The current egress service gets its destination policy from the runtime grant. |
| `dashboard-secrets` | Supply the scoped credentials below and the WorkOS keys if you use the example's AuthKit patch. |
| `mcp-secrets` | Supply `mcp_exchange_token` matching the control plane. |

## Configure the subscription resolver

For native subscriptions, set the same `subscription_gateway_token` in
`controlplane-secrets` and `inference-gateway-secrets`. Add the controller's
`gateway_service_token` to `controlplane-secrets` and set
`credential_encryption_key` there.

1. Issue a server certificate for the `controlplane` DNS name. Create the
   `subscription-resolver-tls` Secret in `harbormaster` with the certificate
   chain as `tls.crt` and its private key as `tls.key`.
2. Create the `subscription-resolver-ca` ConfigMap in `harbormaster` with the
   trusted issuer certificate in `ca.crt`. For a self-signed server certificate,
   use that certificate as the trust anchor.
3. Roll out the control plane and inference gateway together. The gateway
   connects to `https://controlplane:8443` and verifies the server certificate.
   Update the resolver URL if you issue the certificate for a different service
   DNS name. Restart both deployments after rotating the certificate or CA.

For provider policy and worker setup, see [subscription credentials](../subscription-agents.md).

## Configure hosted platform administrators

Set `PLATFORM_ADMIN_EMAILS` on both the dashboard and control plane. Use the same comma-separated list of verified sign-in email addresses on both deployments. Each administrator also needs access through the configured sign-in provider. The default list is empty.

Platform administrators can manage projects, workers, connection profiles and forge connections across the installation. Personal subscriptions and saved views keep their signed-in owner. Remove an address and roll out both deployments to revoke the role.

## Configure hosted dashboard access

1. Provision `dashboard_read_token` and `dashboard_human_signing_key` as separate random values of at least 32 characters. Use identical values in `controlplane-secrets` and `dashboard-secrets`. Keep the control token and credential encryption key in the control-plane Secret.
2. In the dashboard container's `env` patch, add the following entries. Keep the example's WorkOS entries when you use WorkOS.

   ```yaml
   - name: DASHBOARD_HUMAN_SIGNING_KEY
     valueFrom:
       secretKeyRef:
         name: dashboard-secrets
         key: dashboard_human_signing_key
   ```

   The base already mounts the dashboard read token. The base control-plane Deployment reads both scoped values from its own Secret.
3. Provision `project_signing_key` and `mcp_token` on the control plane. The static MCP token grants access to project `default`. Generate a distinct `mcp_exchange_token` of at least 32 characters and provision it on the control plane, MCP, and optional Hermes MCP service. The control plane validates incoming credentials and signs short-lived project access tokens. Rotate the old project signing key when upgrading. Provision `credential_encryption_key` for the control plane if you store integration credentials.
4. Configure [WorkOS](../authkit.md) or replace the WorkOS settings with the OAuth2 Proxy settings in that guide. Set `PROJECT_CREATOR_EMAILS` on the control plane if approved users need to create projects. Grant users access through project membership.
5. Check the rendered dashboard Deployment for the scoped credentials. Confirm its Secret excludes `control_token`. Test access with an invited user and with an approved user who has no membership in the project.

## Validate

```sh
make kubernetes-check
kubectl kustomize /path/to/environment
kubectl --context YOUR_CONTEXT apply --server-side --dry-run=server -k /path/to/environment
kubectl --context YOUR_CONTEXT diff --server-side -k /path/to/environment
```

The server dry run requires the cluster's operators, server APIs and admission
rules. Review the diff before applying the overlay. The example provisions project application namespaces named `hm-prj-*` and uses separate `hm-wrk-*` namespaces for isolated workers with private ReadWriteOncePod storage. Workspace policies and admission enforce
restricted pods, scoped gateway access and project ownership. See the
[Kubernetes operations guide](../k3s.md) for acceptance and recovery.


## Configure core egress and database TLS

Supply a PostgreSQL URL with `sslmode=verify-full` for the control plane.
Mount the CA certificate and set `sslrootcert` to its path when the server
certificate uses a private CA. The production control plane validates the
database URL before opening storage.

The base isolates core egress. Its policies allow cluster DNS, named platform
dependencies, and public HTTPS for services that contact external providers.
Before rollout, configure the exact addresses and ports used by your database,
object store, OAuth proxy, Vault, and provider endpoints. Allow the Kubernetes
API address seen by the CNI for the runtime and agent-sandbox controllers.
Clusters using host-network API servers or NodeLocal DNS need explicit address
rules for those endpoints. Keep worker pods outside the core rules.

The static default worker lives in `hm-wrk-default`. Install the registry pull
secret in that namespace. When upgrading an existing installation, stop the
old worker and migrate its persistent data before switching the binding.
Kubernetes volumes and Secrets do not move between namespaces automatically.

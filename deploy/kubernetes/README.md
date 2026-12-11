# Kubernetes deployment

See the [Kubernetes configuration guide](../../docs/content/docs/operations/kubernetes.md).

## Authenticate internal service traffic

The `overlays/ambient-mtls` overlay applies Istio ambient mutual TLS to the core
Deployments and the default workspace namespace. The runtime controller enrolls
new worker namespaces and verifies their transport NetworkPolicies. This overlay
requires the network separation and database certificate settings in the base.
Apply any optional Hermes or ingress components **before** the ambient component
so their Deployments and NetworkPolicies receive its patches.

Install the Istio ambient profile with Istiod, CNI and ztunnel on every worker
node. The cluster operator owns the mesh issuer, CA distribution and component
updates. Use the platform-specific CNI directories and verify that
`istioctl ztunnel-config workloads --node NODE` lists each enrolled worker and
core service with the HBONE protocol. Pilot the exact Kata runtime, CNI and
storage class before rollout. A runtime without ambient interception cannot
serve the worker's HBONE-only ingress.

Each core service has a distinct service account. Destination policies in
`components/ambient-mtls/authorization.yaml` enumerate caller identities and
application ports. NetworkPolicy restricts the underlying tunnel on TCP 15008
to the same peers. Liveness and readiness checks execute inside enrolled
containers. The runtime retains its workspace grant checks for agent requests,
streaming console sessions and preview traffic. The reference ingress comes from
the `harbormaster-ingress` account in `istio-ingress`. Enroll this gateway and
set its Pod label to `app: harbormaster-ingress`, or patch both its transport
identity and NetworkPolicy selector for your ingress installation. Explicitly
configure identities for any additional external MCP ingress.

1. Install the issuers, mesh components and destination policies. Preserve a
   separate, audited Kubernetes administrator channel. Set the deployment ID,
   trust domain, ingress account, and workspace account in the policies if they
   differ from the reference values. Reserve the `hm-wrk-*` namespace prefix for
   the controller. Permit only the controller to create workspace identities.
2. Stop provisioning and drain existing workers. Enroll callers, then destinations.
   Apply the transport NetworkPolicies for each destination after its callers use
   HBONE. Reconcile existing worker namespaces and their policies with the new
   template before enabling `KUBERNETES_AMBIENT_MTLS`. The controller refuses
   incompatible policy or namespace settings.
3. Test a dashboard request, controller-to-worker access and a workspace-to-gateway
   call. Verify an unrelated identity and an unenrolled client cannot reach the
   same listener. Restart a worker and repeat. During workload certificate
   rotation, open a long-lived console or preview connection, verify its stream
   stays usable and check the new leaf serial with
   `istioctl ztunnel-config certificates --node NODE`.
4. For PostgreSQL, issue a certificate with the service DNS hostname in its SAN.
   Include its CA bundle in the mounted control-plane Secret and reference it in
   the DSN with `sslmode=verify-full&sslrootcert=/run/secrets/postgres_ca`.
   Configure the server's `pg_hba.conf` to reject network clients without TLS.
   The Compose deployment uses `deploy/config/postgres-hba.conf`. For external
   object storage use an HTTPS endpoint with a verified CA. Before CA rotation,
   publish a bundle containing both roots. Restart clients, rotate the server
   certificate, reconnect and verify the hostname, then remove the old root.
5. To roll back a destination, drain its requests, restore its previous
   NetworkPolicy and remove the destination's mesh restrictions and enrollment.
   Preserve application tokens, project authorization and database TLS. Resume
   traffic after checking each declared caller.

See the [Istio network policy guide](https://istio.io/latest/docs/ambient/usage/networkpolicy/)
and [ambient platform prerequisites](https://istio.io/latest/docs/ambient/install/platform-prerequisites/).

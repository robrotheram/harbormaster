+++
title = "Security boundaries and verification"
aliases = ["/docs/security/"]
+++

The default Docker Compose deployment is for local development and synthetic data. Review the [support status](../operations/_index.md#support-status) before choosing a runtime.

The optional [Firecracker backend](../firecracker.md) replaces workspace containers
with jailed microVMs that have no network interface. Install it on a dedicated KVM host and run the host acceptance checks before use.

## Trust boundaries

| Crossing | Check |
| --- | --- |
| Browser to dashboard | Local operator authentication or hosted identity. |
| Dashboard or MCP to control plane | Scoped credentials and project authorization on the requested operation. |
| Control plane to runtime controller | Separate controller credential and a bounded set of management operations. |
| Worker to a policy service | Generation-bound grant for the service’s audience, followed by the service policy. |
| Project to project | Approved exchange grants and selected exports. Worker files stay owned by their project. |

The controller is trusted to manage host compute. Workers can run agent-supplied code, so their results and activity are untrusted input. Design for the applicable runtime’s isolation limits and keep the control plane and controller on private network paths. [Deployment topology](deployment-model.md)

## Access and credential controls {#implemented-controls}

- Only the trusted runtime controller receives the Docker socket. It exposes fixed lifecycle operations and a bounded workspace API forwarder, not arbitrary Docker requests, images, mounts, runtime flags or host paths.
- Each workspace receives its own container, internal network and persistent volume; it runs as a non-root user with a read-only root filesystem, dropped capabilities, no new privileges and CPU/memory/PID bounds.
- Workspace grants are derived from a controller-held secret and a container generation. Gateways validate them against currently running, deployment-owned containers. The controller rejects new requests using a stopped container's grant.
- Separate processes handle inference and certificate-backed operations. Provider credentials and certificate keys stay in trusted services. Gateways accept named destinations and operations.
- The inference gateway resolves the personal Project Agent owner’s default for Codex or Claude. A manually created private worker can use an explicit binding belonging to its owner. Shared and ownerless workers cannot resolve personal accounts. It enforces provider, model, and destination allowlists. Workers receive a separate generation grant for each audience. A grant accepted by the inference gateway cannot authorize broker, egress, or workspace API requests. Active inference streams recheck authorization and stop after revocation. See [subscription credentials](../subscription-agents.md).
- The dashboard read credential grants access to the allowlisted operational snapshot. Hosted project routes use separate signed human claims. The conversation list and pins belong to one user in one project. Local operator sessions share a single identity.
- MCP and the management API require provisioned credentials. Local mode uses one operator identity. Hosted project operations also check project membership.
- The local launcher uses workspace-specific browser origins and scoped, one-use connection tickets. It forwards native T3 HTTP/WebSocket traffic to that workspace, with native credentials held by the workspace supervisor. The local dashboard requires Basic authentication and carries local operator authority.
- Desktop attachment uses a separate `desktop-ws-….localhost` origin with native T3 pairing, token exchange and client authorization. Management-hop credentials never substitute for desktop authority. Foreign web Origins and cross-workspace native tokens are rejected. The loopback launcher may issue a pairing link under its existing operator authority; keep the link private.
- File handoffs require the caller to own both workers. They copy a bounded regular file within the project and create the destination without replacing an existing file. Worker file exports and handoffs exclude private requests under `work-requests/`.
- Stop uses a workspace quiesce handshake, atomically refusing new tasks before stopping an idle runtime. Unknown activity blocks automatic stop. Transport disconnect does not cancel accepted tasks.

## Conversation access

Project members share the task board, project worktrees, published artifacts, review discussions, whiteboard diagrams, and published documentation. Check outputs for private text before you publish them. A controller change keeps the worktree and starts a new private exchange for the next controller. Their agent receives no transcript from the previous controller.

Project administrators can read recorded messages in [Settings under Audit](../workspace-history.md#audit-a-project). Ordinary task and Design pages use the signed-in user's access, including for administrators. The audit view grants no access to another person's live shell or worker history export.

A named user can send private instructions only to a worker they own. Automation uses workers created with a project credential for the same project. The local operator keeps access to legacy workers with no recorded owner. For older automation that targeted an operator worker, create a dedicated worker with the project credential and update the job's worker ID.

## Worker egress

![A running worker uses a generation-bound grant with the inference gateway, credential broker, or egress gateway. Each service uses the runtime controller as its grant verifier and enforces its own model, operation, or network destination policy.](diagrams/worker-egress.svg)

These are the mediated paths in the Docker deployment. Dashed arrows show grant verification. Each service checks the grant for its own audience and applies its own policy. Provider credentials and certificate keys stay in trusted services. See [connection profiles](#workspace-connection-profiles) for the separate direct egress path in Fully open mode.

## Docker isolation limits {#important-unverified-boundaries}

Docker internal networks are not a complete host firewall. Host listeners, DNS, IPv6, gateway interfaces and multihomed platform services require adversarial testing and host enforcement. An explicit loopback-only DNS forwarder configuration removes the default public DNS fallback from the workspace execution profile, but its behavior still requires Docker-level verification.

The development controller therefore reports `network_status=unverified`. It does not claim that network segmentation proves allowlist-only containment against a compromised guest.

The Docker controller requires runc when starting a workspace. It rejects legacy Kata containers at startup and rejects a legacy `WORKSPACE_RUNTIME=kata` setting. Kata deployment uses the Kubernetes backend.

Docker refuses workspace startup when `REQUIRE_VERIFIED_ISOLATION=true`. Kubernetes also refuses verified-isolation startup while its runtime reports isolation as unverified. Firecracker checks its mandatory VM controls when starting a worker.

The Docker socket grants root-equivalent host authority to the runtime controller. Host administrators are trusted. Do not expose the controller on the LAN or mount its socket/credential into untrusted components.

## Release gates for sensitive data {#remaining-release-gates-for-sensitive-data}

1. Pin and verify the selected Kubernetes Kata/VMM/storage combination, one VM per workspace, guest-root containment, resource bounds and host backend confinement.
2. Enforce and test host-side deny rules covering forwarding, host INPUT, DNS and IPv6; gateway loss, policy failure and daemon restarts must preserve denial.
3. Verify real hosted identity, project membership, credential scope, and revocation in the target installation.
4. Provision approved provider credentials and broker certificates for the integrations you enable. Review which workspace data may leave through inference and results.
5. Revalidate native T3 browser/HTTP/WebSocket access, disconnect/reconnect, cold starts and provider compatibility under the chosen microVM and host policies. Native browser access and desktop pairing/token exchange/WebSocket calls have functional Docker checks; remote exposure remains a separate gate.

No test involving mocks or ordinary containers establishes these gates. Review [Docker daemon security](https://docs.docker.com/engine/security/) and the [Kata threat model](https://github.com/kata-containers/kata-containers/blob/main/docs/threat-model/threat-model.md) before changing this boundary.

## Upgrade worker credentials

Drain running workers before upgrading the controller and worker images together.
Recreate Docker worker containers with the new worker image while retaining their
owned volumes. For Kubernetes, suspend each sandbox and update to the new worker
image before resuming it. Rebuild and restage the Firecracker guest image before
starting new VMs. The controller rejects grants issued by the previous version.

## Workspace connection profiles

Workspace settings default to Blocked. The optional Development allowlist
permits GitHub and public package indexes, archives and shared download hosts
on TCP port 443. This grants access to the entire listed host, including other
content served by a shared CDN. Use a smaller custom allowlist for projects
that need fewer destinations.

GitHub only allows `github.com:443`. Each allowlist or worker-specific policy
accepts up to 64 exact public hostname/IP and TCP port pairs. A worker can
combine up to 32 allowlists. The proxy permits a destination if any selected
allowlist includes the exact pair, up to 120 distinct pairs. Blocked and Fully
open must each stand alone. If a profile becomes incompatible, the control plane
rejects the entire update and preserves the last applied policy.

Rules have no wildcard, URL or guest DNS fallback. HTTP and HTTPS use the trusted egress proxy, which resolves destinations,
rejects private/loopback/link-local addresses and verifies a generation-bound grant.
HTTP redirects are returned to clients; each subsequent request is checked again.
CONNECT checks the destination. Encrypted paths, methods, and payloads are opaque to the proxy. Private/LAN targets are excluded from custom allowlists.

Only platform administrators can select a profile with Fully open policy. On a
dedicated Linux Docker host using iptables, run
`sudo ./deploy/docker/block-instance-metadata` after Docker starts and after
each firewall reset. This drops traffic to the instance metadata address from
Docker's user-defined bridges (`br-*`), including new workspace internet bridges.

Fully open is an explicit per-workspace opt-out from destination restrictions. It
adds a separate owned non-internal Docker bridge and normal external DNS; native
tools use direct networking, including TCP/UDP, SSH, Internet and reachable LAN/host
services. Private homes and volumes retain project ownership, but unrestricted networking is not a
network confidentiality boundary between projects or against the host.

The workspace must be stopped before changing into or out of fully open mode. On
start, a stopped container is recreated as needed using the same validated data
volume and home. Runtime configuration reports the actual mode separately from
the desired profile. Applying restricted rules while an open network remains
attached is refused. Fully open intentionally continues direct egress if platform
services fail; proxy modes fail closed when their grant verifier is unavailable.

Fully open is never enabled by default or silently selected.

Workspace supervisors run alongside agent code. Treat their activity, results,
and artifact metadata as untrusted. The control plane checks work-item download
bytes against the SHA-256 digest recorded for the artifact before serving them.


## Hosted worker and preview domains

The hosted console and previews currently share a registrable domain with the dashboard.
A worker page can set parent-domain cookies that browsers then send to the dashboard.
The console proxy strips browser cookies after checking the console session.

For a deployment that hosts untrusted worker content, allocate a separate registrable domain
for worker and preview hosts. Moving the wildcard DNS record alone is insufficient.
The hosted ingress, generated connection URLs, dashboard frame policy, preview ticket host
checks, and browser URL validation must all use the worker domain. Route that domain to the
worker ingress with its own TLS certificate. Keep the identity provider callback on the
dashboard domain. Verify embedded previews with browsers that block third-party cookies
before enabling the deployment.

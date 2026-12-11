# Internal transport authentication

Proposed for maintainer review. Kubernetes services exchange bearer tokens over internal HTTP. Database clients also need a deployment contract for server identity verification.

## Trust boundaries

Use a Kubernetes mesh with strict mutual TLS for service traffic. Give each service account a distinct workload identity. Authorize each destination by source identity and port. Preserve application token scope, project checks and NetworkPolicy. Inventory calls from dynamically created worker namespaces and runtime controllers before enforcing policy. Include streaming console and preview traffic, health probes and certificate renewal in that inventory.

Require PostgreSQL clients to verify both the certificate chain and database hostname. Distribute the issuing CA as a mounted file and use a DNS name covered by the server certificate. Configure the database to reject plaintext connections. Document how clients pick up changes to the CA bundle before the old chain expires.

## Rollout

Choose a supported mesh and certificate issuer with the cluster operator. Inventory network edges in a disposable pilot, install trust bundles, then enable authenticated transport one destination at a time. Deny plaintext at the receiving end once every legitimate caller uses TLS. Preserve emergency administration through a separately authenticated channel.

Test an untrusted caller, an incorrect PostgreSQL hostname, a certificate rotation during long-lived streams, and a restarted worker. Verify only declared identities reach each service. Approve mesh ownership, rotation policy and supported worker paths before implementation. Roll back policy by destination while keeping application authorization active.

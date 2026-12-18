+++
title = "Subscription credentials"
+++

## Personal agent subscriptions

Open **Connections** at the bottom of the sidebar. This page combines
**Agent subscriptions** (private to the signed-in user) with **Repository
connections** (shared across the platform). Existing `/app/repositories` links
open the repository section of this page.

Choose **Add subscription**, name the account, and select **ChatGPT / Codex** or
**Claude**. Each user can save up to 50 accounts. To change an existing account,
choose **Edit**. Workers bound to that account pick up its replacement.

### Renew a Codex login automatically

1. Create a dedicated Codex home on your computer and sign in with ChatGPT.

   ```sh
   mkdir -p -m 700 "$HOME/.codex-harbormaster"
   CODEX_HOME="$HOME/.codex-harbormaster" codex -c 'cli_auth_credentials_store="file"' login --device-auth
   ```

2. In **Connections**, select **Automatically renew a dedicated Codex login**.
3. Import `~/.codex-harbormaster/auth.json` and save the subscription.

Use your usual Codex home for other sessions. Only one saved subscription should
use each dedicated login because OpenAI can rotate its refresh token. Bind that
subscription to as many workers as needed. The control plane needs HTTPS access
to `auth.openai.com`. It renews the access token when a worker needs it, including
after an idle period. If OpenAI revokes the login, repeat these steps in **Edit**.

Existing file imports contain only an access token. To enable renewal for one,
edit the saved Codex subscription and import a dedicated login once.

### Use an API key or a LiteLLM token

1. Select **API key or proxy token** for either provider.
2. For direct access, enter your OpenAI or Anthropic API key and leave **Proxy origin** empty.
3. For LiteLLM, enter a virtual key and the HTTPS origin your operator approved,
   such as `https://litellm.example.com`. The gateway adds the API path.
4. Save the subscription. Edit it to replace the key if its issuer expires or revokes it.

The control plane encrypts credentials with the owner and the saved account ID.
Workers receive a worker grant. The inference gateway receives the access token
or API key for the bound account. Refresh tokens stay in the control plane.
Keep the credential encryption key or keyring with database backups.

**Subscription login file** imports a snapshot of a Codex or Claude Code login.
For Claude, use an Anthropic API key or proxy token for ongoing gateway access.
Snapshot imports require a fresh login file when the access token expires.

### Choose the account for your work

In **Connections → Agent subscriptions**, set a default for each provider you use.
The Project Agent uses your default automatically. The gateway checks the account
again during inference. Changing or removing the default can interrupt an active run.
Your teammates have their own workers and defaults, even in the same project.

For a manually created private worker, open **Agents → Workers**, choose the worker
and open **Settings → Subscriptions**. You can select one account per provider.
An explicit selection takes precedence over your default on that worker.
Removing the account does not transfer ownership of the worker.

Hosted ownership comes from the verified OAuth2 Proxy or WorkOS session.
Local loopback mode uses one local-operator identity. Project and MCP credentials
cannot use a member’s personal agent. Shared workspaces and workers created before
owner tracking cannot resolve personal logins. After upgrading, select your default
in **Connections** and start a new thread with the Project Agent. Keep older workers
available for any work stored only on their private disks.

Add a `subscriptions.providers` policy to the inference gateway config. Set the
runtime controller's `CODEX_MODEL` and `CLAUDE_MODEL` to the approved model names
for the providers you enable.

Give the inference gateway and control plane the same random
`SUBSCRIPTION_GATEWAY_TOKEN` of at least 32 characters. Use a value distinct
from other service credentials and encryption keys. The control plane uses
the controller's gateway service token to verify the forwarded worker grant.
The resolver matches the verified workspace and project to the stored worker.
It returns credentials only through its HTTPS listener on port 8443.

New imports use the controlplane-only encryption key when configured. Set
`CREDENTIAL_ENCRYPTION_KEY_FILE` for a single persistent key, or set
`CREDENTIAL_ENCRYPTION_KEYRING_FILE` with a JSON object containing `active`
and `keys` to retain old key IDs during rotation. Keep the legacy control token
available until untagged credentials have been re-imported. Compose provisions
a dedicated key on bootstrap.

New T3 consoles enable Claude when `CLAUDE_MODEL` is configured; existing explicit
provider settings are preserved, so enable the Claude provider in T3 if previously
disabled. Both native agents use the worker grant and provider-specific gateway
route. For retained Kubernetes workers, update the suspended Sandbox image/model
template before restarting; controller defaults do not rewrite existing templates.
No user login is bundled in deployment manifests.

## Configure Compose

Copy `deploy/config/inference.json` to a file under `.local/` and add the
providers you use. For example, this policy enables Codex and keeps fixture
inference available.

```json
{
  "models": ["fixture"],
  "subscriptions": {
    "providers": {
      "codex": {
        "models": ["gpt-6.1-sol"],
        "discover_models": true,
        "network": {"allowed_hosts": ["chatgpt.com"]}
      }
    }
  }
}
```

With `discover_models` enabled, the gateway adds models available to the signed-in ChatGPT account to the configured list. It checks the catalog using the Codex version built into the worker. Leave this option off to restrict selection to the models you list.

For direct OpenAI API keys, add `api.openai.com` to the Codex provider's
`network.allowed_hosts`. To allow a proxy, add its exact HTTPS origin to
`proxy_origins` and its hostname to `network.allowed_hosts` for each provider.
For example, this Codex policy supports subscription, API key, and LiteLLM access.

```json
{
  "models": ["fixture"],
  "subscriptions": {
    "providers": {
      "codex": {
        "models": ["my-codex-model"],
        "proxy_origins": ["https://litellm.example.com"],
        "network": {
          "allowed_hosts": ["chatgpt.com", "api.openai.com", "litellm.example.com"]
        }
      }
    }
  }
}
```

Set the model name to one the destination serves. The proxy must accept the
OpenAI Responses API for Codex or the Anthropic Messages API for Claude.
For a private proxy, set `network.allow_private` and allow its address range
in `network.allowed_cidrs`. When set, this range also applies to direct
destinations for that provider.

For Claude, add a `claude` provider with your approved model and
`api.anthropic.com` as the allowed host. Set `INFERENCE_POLICY_FILE` in `.env` to
the policy path. Set `INFERENCE_GATEWAY_MODE=subscription` if every task must
select a native agent.

Run `make up` to provision the resolver token and apply the configuration.
Then import your login in **Connections** and set it as your default.
After a gateway is recreated, open each running worker in the dashboard to
reconcile its network attachment.

Bootstrap creates a local resolver certificate valid for one year. Before it
expires, move both `subscription_resolver_tls` and `subscription_resolver_ca`
out of `.local/secrets` to protected storage. Run `make bootstrap`, then
`docker compose up -d --no-deps --force-recreate --wait controlplane inference-gateway`.

## Configure Kubernetes

Set `GATEWAY_MODE=subscription` on the inference gateway and control plane for
a subscription-only deployment. Provision the resolver certificate, trust
bundle, and credentials before rolling out both services.
[Kubernetes subscription configuration](operations/kubernetes.md#configure-the-subscription-resolver)

## Replace an expired login

Sign in again through Codex or Claude Code. Open **Connections**, edit the
existing subscription, and import the new login. Workers already bound to that
subscription pick up the replacement automatically.

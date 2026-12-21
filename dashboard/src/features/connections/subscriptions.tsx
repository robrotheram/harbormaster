import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipButton } from "@/shared/tooltip-button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Empty,
  Modal,
  ErrorNotice,
  QueryErrorNotice,
} from "@/shared/components";
import { request } from "@/shared/http";

export type AgentSubscription = {
  id: string;
  name: string;
  provider: "codex" | "claude";
  account_id?: string;
  mode?: string;
  auto_renew?: boolean;
  proxy_origin?: string;
  expires_at: number;
  expired: boolean;
  workers: string[];
  default?: boolean;
};
export const subscriptionKey = ["my-subscriptions"];
export const providerNames = { codex: "ChatGPT / Codex", claude: "Claude" };
export function useSubscriptions() {
  return useQuery({
    queryKey: subscriptionKey,
    queryFn: ({ signal }) =>
      request<{ items: AgentSubscription[] }>(
        "/subscriptions",
        undefined,
        signal,
      ),
    retry: false,
  });
}

export function AgentSubscriptions() {
  const query = useSubscriptions();
  const client = useQueryClient();
  const [editing, setEditing] = useState<AgentSubscription | "new" | null>(
    null,
  );
  const [deleting, setDeleting] = useState<AgentSubscription>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [message, setMessage] = useState("");
  async function toggleDefault(item: AgentSubscription) {
    setBusy(true);
    setError(undefined);
    try {
      await request(`/subscriptions/${encodeURIComponent(item.id)}`, {
        default: !item.default,
      });
      await client.invalidateQueries({ queryKey: subscriptionKey });
      setMessage(
        item.default
          ? "Default removed."
          : `${item.name} is now your default for ${providerNames[item.provider]}.`,
      );
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!deleting) return;
    setBusy(true);
    setError(undefined);
    try {
      await request(
        `/subscriptions/${encodeURIComponent(deleting.id)}/delete`,
        {},
      );
      await client.invalidateQueries({ queryKey: subscriptionKey });
      setMessage(`${deleting.name} deleted and unloaded from its workers.`);
      setDeleting(undefined);
    } catch (error) {
      setError(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      aria-label="Agent subscriptions"
      className="min-w-0 space-y-5 wrap-anywhere"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Only you can manage these subscriptions.
        </p>
        <Button
          className="h-auto min-h-8 max-w-full whitespace-normal"
          onClick={() => {
            setMessage("");
            setEditing("new");
          }}
        >
          <Plus className="size-4" />
          Add subscription
        </Button>
      </div>
      {!!query.data?.items.length && (
        <p className="form-note">
          The Project Agent uses each provider’s default. Workers you create can
          use a different account.
        </p>
      )}
      {!!error && !deleting && <ErrorNotice error={error} />}
      {query.isPending && <p role="status">Loading subscriptions…</p>}
      <QueryErrorNotice query={query} />
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
      {query.data?.items.length === 0 && (
        <Empty title="No subscriptions saved">
          Connect a ChatGPT or Claude account to run an agent.
        </Empty>
      )}
      <div className="grid grid-cols-1 gap-3">
        {query.data?.items.map((item) => (
          <article
            key={item.id}
            aria-label={item.name}
            className="dashboard-panel flex flex-wrap items-center justify-between gap-4 p-4 sm:p-5"
          >
            <div className="min-w-0 space-y-1">
              <h2 className="settings-panel-title wrap-anywhere">
                {item.name}
              </h2>
              <p className="text-sm text-muted-foreground">
                {providerNames[item.provider]}
                {item.account_id ? ` · ${item.account_id}` : ""}
              </p>
              <p className="text-sm">
                <span
                  className={
                    item.expired ? "text-destructive" : "text-muted-foreground"
                  }
                >
                  {item.mode === "api_key"
                    ? item.proxy_origin || "Provider API key"
                    : item.expired
                      ? "Login expired — import a fresh login"
                      : item.auto_renew
                        ? "Renews automatically"
                        : `Expires ${new Date(item.expires_at * 1000).toLocaleString()}`}
                </span>
              </p>
              <p className="text-xs text-muted-foreground">
                {item.default && "Default · "}
                {item.workers.length
                  ? `Loaded into ${item.workers.length} worker${item.workers.length === 1 ? "" : "s"}`
                  : "Not loaded into any worker"}
              </p>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-auto min-h-7 max-w-full whitespace-normal"
                disabled={busy || (item.expired && !item.default)}
                onClick={() => void toggleDefault(item)}
              >
                {item.default ? "Remove default" : "Set as default"}
              </Button>
              <TooltipButton
                variant="ghost"
                size="icon"
                aria-label={`Edit subscription ${item.name}`}
                onClick={() => {
                  setMessage("");
                  setEditing(item);
                }}
              >
                <Pencil aria-hidden />
              </TooltipButton>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setError(undefined);
                  setDeleting(item);
                }}
              >
                Delete
              </Button>
            </div>
          </article>
        ))}
      </div>
      {editing && (
        <SubscriptionForm
          subscription={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            setMessage("Subscription saved.");
          }}
        />
      )}
      {deleting && (
        <Modal
          title="Delete subscription"
          onClose={() => {
            if (!busy) setDeleting(undefined);
          }}
        >
          <p>
            Delete <strong>{deleting.name}</strong>? It will be unloaded from
            all its workers, ending active inference requests using this
            account.
          </p>
          {!!error && <ErrorNotice error={error} />}
          <div className="form-actions">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setDeleting(undefined)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => void remove()}
            >
              Delete subscription
            </Button>
          </div>
        </Modal>
      )}
    </section>
  );
}

function SubscriptionForm({
  subscription,
  onClose,
  onSaved,
}: {
  subscription?: AgentSubscription;
  onClose: () => void;
  onSaved: () => void;
}) {
  const client = useQueryClient();
  const [name, setName] = useState(subscription?.name || "");
  const [provider, setProvider] = useState<"codex" | "claude">(
    subscription?.provider || "codex",
  );
  const savedMethod = subscription?.auto_renew
    ? "renew"
    : subscription?.mode || "file";
  const [method, setMethod] = useState(subscription ? savedMethod : "renew");
  const [token, setToken] = useState("");
  const [proxyOrigin, setProxyOrigin] = useState(
    subscription?.proxy_origin || "",
  );
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      let auth: unknown;
      if (method === "api_key" && token.trim()) {
        auth = {
          auth_mode: "api_key",
          api_key: token.trim(),
          proxy_origin: proxyOrigin.trim().replace(/\/$/, ""),
        };
      } else if (method !== "api_key" && file) {
        if (file.size > 64 * 1024)
          throw new Error("Choose a login file smaller than 64 KiB.");
        const input = JSON.parse(await file.text());
        if (provider === "codex") {
          if (
            input.auth_mode !== "chatgpt" ||
            input.OPENAI_API_KEY ||
            !input.tokens?.access_token ||
            !input.tokens?.account_id
          )
            throw new Error(
              "Choose a Codex auth.json created by signing in with ChatGPT.",
            );
          if (method === "renew" && !input.tokens.refresh_token)
            throw new Error(
              "The dedicated Codex login must include a refresh token.",
            );
          auth = {
            auth_mode: "chatgpt",
            ...(method === "renew" && { auto_renew: true }),
            tokens: {
              access_token: input.tokens.access_token,
              account_id: input.tokens.account_id,
              ...(method === "renew" && {
                refresh_token: input.tokens.refresh_token,
              }),
            },
          };
        } else {
          const oauth = input.claudeAiOauth;
          if (
            !oauth?.accessToken ||
            !oauth.expiresAt ||
            !Array.isArray(oauth.scopes)
          )
            throw new Error(
              "Choose a Claude Code .credentials.json created by signing in with Claude.",
            );
          auth = {
            claudeAiOauth: {
              accessToken: oauth.accessToken,
              expiresAt: oauth.expiresAt,
              scopes: oauth.scopes,
            },
          };
        }
      }
      await request(
        subscription
          ? `/subscriptions/${encodeURIComponent(subscription.id)}`
          : "/subscriptions",
        { name: name.trim(), provider, ...(auth ? { auth } : {}) },
      );
      setFile(undefined);
      await client.invalidateQueries({ queryKey: subscriptionKey });
      onSaved();
    } catch (error) {
      setError(error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={subscription ? "Edit subscription" : "Add subscription"}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form onSubmit={save} className="space-y-4">
        {!!error && <ErrorNotice error={error} />}
        <label className="grid gap-2 text-sm">
          Name
          <Input
            autoFocus
            required
            maxLength={80}
            value={name}
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Personal or Work"
          />
        </label>
        <label className="grid gap-2 text-sm">
          Provider
          <NativeSelect
            aria-label="Provider"
            value={provider}
            disabled={busy || !!subscription}
            onChange={(e) => {
              setProvider(e.target.value as "codex" | "claude");
              setMethod(e.target.value === "codex" ? "renew" : "api_key");
              setProxyOrigin("");
              setToken("");
              setFile(undefined);
            }}
          >
            <option value="codex">ChatGPT / Codex</option>
            <option value="claude">Claude</option>
          </NativeSelect>
        </label>
        <label className="grid gap-2 text-sm">
          Authentication
          <NativeSelect
            aria-label="Authentication"
            value={method}
            disabled={busy}
            onChange={(event) => {
              setMethod(event.target.value);
              setFile(undefined);
              setToken("");
            }}
          >
            {provider === "codex" && (
              <option value="renew">
                Automatically renew a dedicated Codex login
              </option>
            )}
            <option value="file">Subscription login file</option>
            <option value="api_key">API key or proxy token</option>
          </NativeSelect>
        </label>
        {method === "api_key" ? (
          <>
            <label className="grid gap-2 text-sm">
              API key or proxy token
              <Input
                type="password"
                autoComplete="new-password"
                value={token}
                disabled={busy}
                maxLength={16384}
                onChange={(event) => setToken(event.target.value)}
              />
            </label>
            <label className="grid gap-2 text-sm">
              Proxy origin (optional)
              <Input
                type="url"
                placeholder="https://litellm.example.com"
                value={proxyOrigin}
                disabled={busy}
                onChange={(event) => setProxyOrigin(event.target.value)}
              />
            </label>
            <p className="form-note">
              Leave the origin empty for the provider API. For a proxy, enter
              its approved HTTPS origin and a token issued for that proxy.
            </p>
          </>
        ) : (
          <>
            <label className="grid gap-2 text-sm">
              {subscription ? "Replace login (optional)" : "Login file"}
              <Input
                key={provider}
                type="file"
                accept=".json,application/json"
                required={!subscription}
                disabled={busy}
                onChange={(e) => setFile(e.target.files?.[0])}
              />
            </label>
            <p className="form-note">
              {method === "renew" ? (
                <>
                  Create the directory <code>~/.codex-harbormaster</code>, then
                  sign in using{" "}
                  <code>
                    CODEX_HOME="$HOME/.codex-harbormaster" codex -c
                    'cli_auth_credentials_store="file"' login --device-auth
                  </code>
                  . Select its auth.json once. Harbormaster encrypts its refresh
                  token and renews the login for your workers. Use your regular
                  Codex home for other sessions.
                </>
              ) : provider === "codex" ? (
                <>
                  Sign in with ChatGPT in Codex on your computer, then select{" "}
                  <code>~/.codex/auth.json</code> (or the file in your
                  CODEX_HOME).
                </>
              ) : (
                <>
                  Sign in with your Claude subscription in Claude Code, then
                  select <code>~/.claude/.credentials.json</code> where
                  available. Some systems keep the login in a system keychain
                  instead of a file.
                </>
              )}
            </p>
            {method === "file" && (
              <p className="form-note">
                Your current access token is encrypted on the server. Import a
                fresh login when it expires.
              </p>
            )}
          </>
        )}
        {subscription && (
          <p className="form-note">
            Replacing the login also updates workers using this subscription and
            ends active inference requests using the old login.
          </p>
        )}
        <div className="form-actions">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={
              busy ||
              !name.trim() ||
              (method === "api_key"
                ? !token.trim() &&
                  (subscription?.mode !== "api_key" ||
                    proxyOrigin !== (subscription?.proxy_origin || ""))
                : !file && (!subscription || savedMethod !== method))
            }
          >
            {busy ? "Saving…" : "Save subscription"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

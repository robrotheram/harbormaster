import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TooltipButton } from "@/shared/tooltip-button";
import { APIError } from "@/shared/http";
import {
  sessionIdentity,
  useUserSession,
  usePlatformAdmin,
} from "@/features/auth/session";
import {
  startMatrixLogin,
  takeMatrixLogin,
  matrixClaim,
  clearMatrixClaim,
} from "./matrix-login";
import { matrixApi, type MatrixSettings } from "./matrix-api";

export function MatrixConnection() {
  const owner = sessionIdentity(useUserSession());
  const admin = usePlatformAdmin();
  const [claim, setClaim] = useState(matrixClaim);
  return (
    <section className="w-full min-w-0 space-y-4 text-sm wrap-anywhere">
      {claim ? (
        <ConfirmChat
          key={owner}
          owner={owner}
          claim={claim}
          close={() => {
            clearMatrixClaim();
            setClaim("");
          }}
        />
      ) : admin ? (
        <Setup key={owner} owner={owner} />
      ) : (
        <Account key={owner} owner={owner} />
      )}
    </section>
  );
}

function ConfirmChat({
  owner,
  claim,
  close,
}: {
  owner: string;
  claim: string;
  close: () => void;
}) {
  const client = useQueryClient();
  const preview = useQuery({
    queryKey: ["matrix-approval", owner],
    queryFn: ({ signal }) =>
      matrixApi.account({ action: "preview", claim }, signal),
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
  const confirm = useMutation({
    mutationFn: () => matrixApi.account({ action: "approve", claim }),
    gcTime: 0,
    onSuccess: () => {
      clearMatrixClaim();
      void client.invalidateQueries({ queryKey: ["matrix-account", owner] });
    },
  });
  if (preview.isPending) return <p role="status">Checking Matrix chat…</p>;
  if (confirm.isSuccess)
    return (
      <div className="grid gap-4">
        <p role="status">
          Connected to <strong>{confirm.data.sender}</strong>. Return to Matrix
          for your answer.
        </p>
        <Button className="justify-self-end" onClick={close}>
          Done
        </Button>
      </div>
    );
  const failed = preview.isError || !preview.data?.sender || confirm.isError;
  return (
    <div className="grid gap-4">
      {failed ? (
        <p role="alert">
          {confirm.error instanceof APIError && confirm.error.status === 409
            ? "This account or chat is already connected. Disconnect it first to change accounts."
            : "This link is no longer available. Ask the bot again for a new link."}
        </p>
      ) : (
        <>
          <p>
            Connect <strong>{preview.data?.sender}</strong> to Harbormaster?
          </p>
          <p className="text-muted-foreground">
            Only confirm if this is your Matrix ID. This chat with{" "}
            <strong>{preview.data?.bot}</strong> will have access to your task
            boards and the Needs attention list on Home.
          </p>
        </>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={close} disabled={confirm.isPending}>
          {failed ? "Close" : "Cancel"}
        </Button>
        {!failed && (
          <Button disabled={confirm.isPending} onClick={() => confirm.mutate()}>
            Connect this chat
          </Button>
        )}
      </div>
    </div>
  );
}

function Account({ owner }: { owner: string }) {
  const [sender, setSender] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const change = useMutation({
    mutationFn: (input: Parameters<typeof matrixApi.account>[0]) =>
      matrixApi.account(input),
    gcTime: 0,
    onSuccess: () => {
      void status.refetch();
    },
  });
  const code = change.data?.code;
  const status = useQuery({
    queryKey: ["matrix-account", owner],
    queryFn: ({ signal }) => matrixApi.account({ action: "status" }, signal),
    gcTime: 0,
    retry: false,
    refetchInterval: (query) =>
      code &&
      !query.state.data?.sender &&
      Date.now() < change.submittedAt + 600000
        ? 3000
        : false,
  });
  if (status.isPending) return <p role="status">Checking account…</p>;
  if (status.isError)
    return (
      <Button variant="outline" onClick={() => void status.refetch()}>
        Retry account check
      </Button>
    );
  const bot = status.data.bot;
  if (!bot)
    return (
      <p className="form-note">
        A platform operator needs to connect the Matrix bot before you can link
        your account.
      </p>
    );
  const linked = status.data.sender;
  const command = "!link " + code;
  return (
    <div className="grid min-w-0 gap-4 text-sm">
      {linked ? (
        <>
          <p className="wrap-anywhere" role="status">
            Connected to <strong>{linked}</strong>. Ask “What tasks do we need
            to do?” or “What needs my attention?” in Matrix.
          </p>
          <Button
            className="justify-self-end"
            variant="outline"
            disabled={change.isPending}
            onClick={() => change.mutate({ action: "unlink" })}
          >
            Disconnect Matrix
          </Button>
        </>
      ) : code ? (
        <>
          <p className="wrap-anywhere">
            From <strong>{sender}</strong>, invite <strong>{bot}</strong> to a
            new encrypted direct chat. Once the bot joins, send this command
            within 10 minutes.
          </p>
          <div className="flex min-w-0 items-center gap-1 rounded-md border py-1 pl-3 pr-1">
            <code className="min-w-0 flex-1 break-all select-all">
              {command}
            </code>
            <TooltipButton
              aria-label="Copy link command"
              variant="ghost"
              size="icon-lg"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(command);
                  setCopyStatus("Copied");
                } catch {
                  setCopyStatus("Select the command to copy it manually.");
                }
              }}
            >
              <Copy />
            </TooltipButton>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span role="status">{copyStatus}</span>
            <Button
              variant="outline"
              disabled={change.isPending}
              onClick={() => {
                setCopyStatus("");
                change.mutate({ action: "cancel" });
              }}
            >
              Cancel code
            </Button>
          </div>
        </>
      ) : (
        <>
          <p>
            Ask <strong>{bot}</strong> “What tasks do we need to do?” in your
            encrypted chat. Open the link in its reply to connect once.
          </p>
          <details>
            <summary className="cursor-pointer font-medium">
              Start a new chat or use a code
            </summary>
            <form
              className="mt-3 grid min-w-0 gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                change.mutate({ action: "link", sender: sender.trim() });
              }}
            >
              <p className="form-note">
                Enter your Matrix ID to invite the bot or connect from another
                device.
              </p>
              <label className="grid gap-2 font-medium">
                Your Matrix ID
                <Input
                  autoComplete="off"
                  placeholder="@name:example.org"
                  maxLength={255}
                  required
                  value={sender}
                  disabled={change.isPending}
                  onChange={(e) => setSender(e.target.value)}
                />
              </label>
              <Button
                className="justify-self-end"
                disabled={change.isPending || !sender.trim()}
              >
                Get link code
              </Button>
            </form>
          </details>
        </>
      )}
      {change.isError && (
        <p role="alert">
          Could not update the link. Check your Matrix ID and try again.
        </p>
      )}
    </div>
  );
}

const statusLabels: Record<MatrixSettings["status"], string> = {
  unconfigured: "",
  waiting: "Waiting for the bot to pick up the settings…",
  connecting: "Connecting to Matrix…",
  connected: "Encrypted sync connected",
  authentication: "Check the bot ID and device access token.",
  encryption:
    "Could not open the encrypted session. Sign in as the bot to create a separate device, or restore its original keys.",
  unreachable: "Could not connect. Check the homeserver URL and try again.",
};

function Setup({ owner }: { owner: string }) {
  const client = useQueryClient();
  const key = ["matrix-settings", owner] as const;
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const settings = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => matrixApi.settings({ action: "status" }, signal),
    retry: false,
    gcTime: 0,
    refetchInterval: (query) =>
      query.state.data?.bot && !editing && !busy ? 4000 : false,
  });
  useEffect(() => {
    const login = takeMatrixLogin(owner);
    if (login === undefined) return;
    if (!login) {
      setError(
        "This sign-in expired or belongs to another session. Sign in again.",
      );
      return;
    }
    void update(login);
  }, [owner]);

  function signIn(revision: number, homeserver: string, bot: string) {
    try {
      startMatrixLogin({ owner, revision, homeserver, bot });
    } catch {
      setError(
        "Check the HTTPS homeserver and full bot ID. Allow session storage to sign in.",
      );
    }
  }

  async function update(
    input: Parameters<typeof matrixApi.settings>[0],
    form?: HTMLFormElement,
  ) {
    setError("");
    setBusy(true);
    try {
      await client.cancelQueries({ queryKey: key });
      const data = await matrixApi.settings(input);
      form?.reset();
      client.setQueryData(key, data);
      setEditing(false);
      setRemoving(false);
      void client.invalidateQueries({ queryKey: ["matrix-account", owner] });
    } catch (e) {
      if (input.action === "login") void settings.refetch();
      if (e instanceof APIError && e.code === "MATRIX_ACCOUNT_MISMATCH") {
        setError(
          "That account doesn’t match the bot ID. Sign in with the bot account.",
        );
      } else if (e instanceof APIError && e.code === "MATRIX_CONFIG_CHANGED") {
        setError("Settings changed. Check the current values and try again.");
        void settings.refetch();
      } else if (input.action === "login") {
        setError(
          "Matrix sign-in failed. Try again or use a new device access token.",
        );
      } else {
        setError(
          e instanceof APIError && e.status === 400
            ? "Use an HTTPS homeserver, a full bot ID and a valid access token."
            : "Could not update the Matrix bot. Try again.",
        );
      }
    } finally {
      setBusy(false);
    }
  }
  const config = settings.data;
  if (busy && !editing && !removing)
    return <p role="status">Connecting the new bot device…</p>;
  if (!config)
    return settings.isError ? (
      <Button variant="outline" onClick={() => void settings.refetch()}>
        Retry bot settings
      </Button>
    ) : (
      <p role="status">Checking bot settings…</p>
    );
  const configured = !!config.bot;
  return (
    <div className="grid min-w-0 gap-4 text-sm">
      {configured && (
        <div className="grid gap-1">
          <p role="status" className="font-medium">
            {statusLabels[config.status]}
          </p>
          <p className="wrap-anywhere text-muted-foreground">
            {config.bot} · {config.homeserver}
          </p>
        </div>
      )}
      {!configured || editing ? (
        <form
          key={config.revision}
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const fields = new FormData(form);
            const homeserver = String(fields.get("homeserver")).trim();
            const bot = String(fields.get("bot")).trim();
            void update(
              {
                action: "save",
                revision: config.revision,
                homeserver,
                bot,
                token: String(fields.get("token")).trim(),
              },
              form,
            );
          }}
          className="grid min-w-0 gap-4"
        >
          {!configured && (
            <p className="form-note">
              Connect a shared bot for private questions about tasks and what
              needs your attention.
            </p>
          )}
          <div className="grid min-w-0 gap-4 md:grid-cols-2">
            <label className="grid min-w-0 gap-1.5 font-medium">
              Homeserver URL
              <Input
                name="homeserver"
                type="url"
                autoComplete="off"
                placeholder="https://matrix.example.org"
                defaultValue={config.homeserver}
                maxLength={2048}
                required
              />
            </label>
            <label className="grid min-w-0 gap-1.5 font-medium">
              Bot Matrix ID
              <Input
                name="bot"
                autoComplete="off"
                placeholder="@harbormaster:example.org"
                defaultValue={config.bot}
                maxLength={255}
                required
              />
            </label>
          </div>
          <Button
            className="sm:justify-self-end"
            type="button"
            disabled={busy}
            onClick={(event) => {
              const fields = new FormData(event.currentTarget.form!);
              signIn(
                config.revision,
                String(fields.get("homeserver")).trim(),
                String(fields.get("bot")).trim(),
              );
            }}
          >
            Sign in with Matrix
          </Button>
          <label className="grid min-w-0 gap-1.5 font-medium border-t pt-4">
            Device access token
            <Input
              name="token"
              type="password"
              autoComplete="new-password"
              maxLength={8192}
              required
            />
          </label>
          <p className="text-muted-foreground">
            For manual setup, use a token from a dedicated device that hasn’t
            enabled encryption.
          </p>
          {configured && (
            <p>
              Changing the homeserver or bot ID disconnects all linked accounts.
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {configured && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setEditing(false);
                  setError("");
                }}
              >
                Cancel
              </Button>
            )}
            <Button variant="outline" type="submit" disabled={busy}>
              {configured ? "Save changes" : "Connect bot"}
            </Button>
          </div>
        </form>
      ) : removing ? (
        <>
          <p>Remove the bot and disconnect all linked accounts?</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setRemoving(false)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() =>
                void update({ action: "remove", revision: config.revision })
              }
            >
              Remove bot
            </Button>
          </div>
        </>
      ) : (
        <>
          {(config.status === "encryption" ||
            config.status === "authentication") && (
            <Button
              className="justify-self-start"
              onClick={() =>
                signIn(config.revision, config.homeserver, config.bot)
              }
            >
              Sign in with Matrix
            </Button>
          )}
          {config.status === "connected" && (
            <Account key={config.bot} owner={owner} />
          )}
          <div className="flex flex-wrap justify-between gap-2 border-t pt-3">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setEditing(true)}
            >
              Edit bot
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setRemoving(true)}>
              Remove bot
            </Button>
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

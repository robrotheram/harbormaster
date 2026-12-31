import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { useUserSession } from "./session";

export function DesktopSignIn() {
  const session = useUserSession();
  const [code, setCode] = useState("");
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");

  async function decide(decision: "connect" | "deny") {
    if (session.status !== "authenticated" || busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/auth/desktop", {
        method: "POST",
        cache: "no-store",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          "X-Workbench-Request": "1",
        },
        body: JSON.stringify({
          user_code: code,
          decision,
          user_id: session.user.id,
          ...(decision === "connect" && remember && { remember: true }),
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (response.status === 204) {
        setCode("");
        setResult(
          decision === "connect"
            ? "Access approved. Return to Harbor."
            : "Access denied. You can close this tab.",
        );
      } else if (response.status === 410) {
        setError("Check the code or start sign-in again in Harbor.");
      } else if (response.status === 429) {
        setError("Too many attempts. Wait a moment and try again.");
      } else {
        setError("Reopen /auth/desktop and check your signed-in account.");
      }
    } catch {
      setError(
        "Could not confirm your choice. Check Harbor before trying again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto grid max-w-md gap-5 px-6 py-16 sm:py-28">
      <div className="flex items-center gap-2 font-medium">
        <img alt="" src="/app/icons/workbench.svg" width="28" height="28" />
        Harbormaster
      </div>
      <h1 className="text-2xl font-semibold tracking-tight">Connect Harbor</h1>
      {session.status !== "authenticated" ? (
        <p>Desktop sign-in requires a hosted account.</p>
      ) : result ? (
        <p role="status">{result}</p>
      ) : (
        <>
          <p className="leading-relaxed wrap-anywhere">
            Harbor can read projects and conversations, start workers and send
            prompts as <strong>{session.user.email}</strong>. Agents can change
            project files and use compute.
          </p>
          <label>
            Code from Harbor
            <Input
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              className="h-12 font-mono text-xl tracking-widest uppercase md:text-xl"
              maxLength={9}
              value={code}
              onChange={(event) => setCode(event.target.value)}
              disabled={busy}
              aria-describedby="code-warning"
            />
          </label>
          <p id="code-warning" className="text-muted-foreground">
            Only enter a code shown on your own desktop. Never use a code
            someone sent you.
          </p>
          <div className="flex items-start gap-3">
            <Checkbox
              id="remember-harbor"
              className="mt-1"
              disabled={busy}
              checked={remember}
              onCheckedChange={(checked) => setRemember(checked === true)}
            />
            <label htmlFor="remember-harbor" className="leading-6">
              Keep Harbor signed in for up to 30 days
              <span className="block text-sm text-muted-foreground">
                Leave unchecked for a 15-minute session.
              </span>
            </label>
          </div>
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-3">
            <Button
              className="min-h-11"
              disabled={busy || !code.trim()}
              onClick={() => decide("connect")}
            >
              Approve access
            </Button>
            <Button
              className="min-h-11"
              variant="outline"
              disabled={busy || !code.trim()}
              onClick={() => decide("deny")}
            >
              Deny
            </Button>
          </div>
        </>
      )}
    </main>
  );
}

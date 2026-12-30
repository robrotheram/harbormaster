import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useUserSession } from "./session";

export function DesktopSignIn() {
  const session = useUserSession();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");

  async function decide(decision: "approve" | "deny") {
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
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (response.status === 204) {
        setCode("");
        setResult(
          decision === "approve"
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
            For 15 minutes, Harbor can read the projects, boards, files and
            design rooms available to <strong>{session.user.email}</strong>. It
            cannot make changes or open workspaces.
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
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-3">
            <Button
              className="min-h-11"
              disabled={busy || !code.trim()}
              onClick={() => decide("approve")}
            >
              Approve read-only access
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

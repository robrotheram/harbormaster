// The homeserver redirects back to the same tab. Remove the one-time token
// before the router starts. Only non-secret request details go in storage.
const slot = "matrix-sign-in";
const path = "/app/connections?tab=matrix";
type SignIn = {
  owner: string;
  revision: number;
  homeserver: string;
  bot: string;
};
type Pending = SignIn & { state: string; expires: number };

export function startMatrixLogin(input: SignIn) {
  const server = new URL(input.homeserver);
  if (
    server.protocol !== "https:" ||
    server.username ||
    server.password ||
    server.pathname !== "/" ||
    server.search ||
    server.hash ||
    !/^@[a-z0-9._=/+-]+:[a-zA-Z0-9.\[\]:-]+$/.test(input.bot)
  )
    throw new Error("Invalid Matrix settings");
  const state = crypto.randomUUID();
  const target = new URL("/_matrix/client/v3/login/sso/redirect", server);
  const callback = new URL(path, location.origin);
  callback.searchParams.set("matrixState", state);
  target.searchParams.set("redirectUrl", callback.href);
  const pending: Pending = {
    ...input,
    homeserver: server.origin,
    state,
    expires: Date.now() + 600000,
  };
  sessionStorage.setItem(slot, JSON.stringify(pending));
  location.assign(target);
}

function readCallback() {
  if (typeof window === "undefined" || location.pathname !== "/app/connections")
    return;
  const params = new URLSearchParams(location.search);
  if (!params.has("matrixState") && !params.has("loginToken")) return;
  history.replaceState(null, "", path);
  try {
    const pending: Pending = JSON.parse(sessionStorage.getItem(slot) || "null");
    if (!pending || pending.state !== params.get("matrixState")) return null;
    sessionStorage.removeItem(slot);
    const token = params.get("loginToken");
    if (!token || Date.now() >= pending.expires) return null;
    return { pending, token };
  } catch {
    return null;
  }
}

// Strip private approval URLs before routing, analytics or navigation.
export let matrixClaim = "";
if (
  typeof window !== "undefined" &&
  location.pathname === "/app/connections" &&
  location.hash.startsWith("#matrix-connect=")
) {
  matrixClaim = location.hash.slice("#matrix-connect=".length);
  history.replaceState(null, "", path);
}
export function clearMatrixClaim() {
  matrixClaim = "";
}

let callback = readCallback();

export function takeMatrixLogin(owner: string) {
  const result = callback;
  callback = undefined;
  if (result === undefined) return;
  if (
    !result ||
    result.pending.owner !== owner ||
    Date.now() >= result.pending.expires
  )
    return null;
  const { bot, homeserver, revision } = result.pending;
  return {
    action: "login" as const,
    bot,
    homeserver,
    revision,
    token: result.token,
  };
}

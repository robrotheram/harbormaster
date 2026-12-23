import { reserve, station } from "./station";
export const repositories = ["availability-api", "rider-web"] as const;
export type Repo = (typeof repositories)[number];
export const scenarios = ["concurrency", "retry", "client"] as const;
export type Scenario = (typeof scenarios)[number];
export const branches = ["main", "develop", "release/2.4", "release/2.5"];
export const routes = {
  "availability-api": {
    host: "GitLab",
    ref: "MR !82",
    job: "API tests",
    source: "hm/41-reserve",
  },
  "rider-web": {
    host: "GitHub",
    ref: "PR #317",
    job: "Browser tests",
    source: "hm/42-riders",
  },
};
export type Check = "Passed" | "Running" | "Failed" | "Unavailable";
type Target = { branch: string; check: Check; merged: boolean; base: string };
export type Event = { candidate: number; title: string; note: string };
export function initial(local: boolean) {
  const target = (branch: string, base: string): Target => ({
    branch,
    base,
    check: "Passed",
    merged: false,
  });
  return {
    local,
    candidate: 1,
    fixed: false,
    feedback: "",
    blocked: false,
    confirmed: false,
    approved: false,
    tested: {} as Partial<Record<Scenario, boolean>>,
    targets: {
      "availability-api": target("release/2.4", "09ec32b"),
      "rider-web": target("develop", "51da0fc"),
    },
    history: [
      {
        candidate: 1,
        title: "Prepared Market Square with one bike",
        note: local
          ? "Local review. Only local branches will change."
          : "GitLab MR !82 and GitHub PR #317 are ready to inspect.",
      },
    ] as Event[],
  };
}
export type State = ReturnType<typeof initial>;
type Action =
  | { kind: "run"; test: Scenario }
  | { kind: "request" | "resolve"; text: string }
  | { kind: "fix" | "accept" | "approve" }
  | { kind: "retarget"; repo: Repo; branch: string }
  | { kind: "ci"; repo: Repo; check: Check }
  | { kind: "land"; repo: Repo };

export function versions(s: State, repo: Repo) {
  const head =
    repo === "rider-web" ? "9c3a6bf" : s.fixed ? "bf45d21" : "ad71c03";
  const target = s.targets[repo];
  // Short mock identifiers keep different test inputs visible in the simulation.
  const result = (Number.parseInt(target.base, 16) ^ Number.parseInt(head, 16))
    .toString(16)
    .padStart(7, "0");
  return { head, result };
}
export function readiness(s: State) {
  const remaining = repositories.filter((r) => !s.targets[r].merged);
  const failed = s.tested.concurrency === false;
  function status() {
    if (!remaining.length) return "Integrated";
    if (s.feedback && !s.fixed) return "Changes requested";
    if (failed) return "Double booking";
    if (!s.confirmed) {
      if (s.tested.concurrency) return "Confirm test result";
      return s.fixed ? "Retest the fix" : "Needs a human test";
    }
    if (s.blocked) return "Open blocker";
    if (remaining.length === 1) return "Partially integrated";
    if (!s.local) return "Ready for provider review";
    return s.approved ? "Approved locally" : "Ready for approval";
  }
  const reason = status();
  const ready = s.confirmed && !s.blocked && !failed && remaining.length > 0;
  return {
    remaining,
    failed,
    reason,
    ready,
    canMerge: ready && (!s.local || s.approved),
  };
}
function exercise(test: Scenario, fixed: boolean) {
  if (test === "concurrency") {
    const result = reserve(station(1), ["Maya", "Sam"], fixed);
    return (
      result.booked.length === 1 &&
      result.bikes === 0 &&
      result.log[1].status === 409
    );
  }
  if (test === "retry") {
    const first = reserve(station(1), ["Maya"], fixed);
    const second = reserve(first, ["Maya"], fixed);
    return (
      second.booked.length === 1 &&
      second.log[0].message === second.log[1].message
    );
  }
  return reserve(station(0), ["Sam"], fixed).log[0].status === 409;
}
export function update(s: State, a: Action): State {
  const { remaining, canMerge, ready } = readiness(s);
  if (!remaining.length) return s;
  const next = { ...s, targets: { ...s.targets } };
  function log(title: string, note: string) {
    next.history = [{ candidate: next.candidate, title, note }, ...s.history];
    return next;
  }
  function rebuild() {
    next.candidate++;
    next.tested = {};
    next.confirmed = false;
    next.approved = false;
  }
  switch (a.kind) {
    case "run": {
      if (remaining.length < 2) return s;
      const pass = exercise(a.test, s.fixed);
      next.tested = { ...s.tested, [a.test]: pass };
      return log(
        a.test === "concurrency"
          ? "Two riders, one bike"
          : a.test === "retry"
            ? "Replay the same request"
            : "Sold-out message",
        !pass
          ? "Failed. Both requests returned 201."
          : a.test === "concurrency"
            ? "Passed. One booking and one sold-out response."
            : a.test === "retry"
              ? "Passed. Both replies reference the same booking."
              : "Passed. The app displayed the sold-out message.",
      );
    }
    case "request":
      if (remaining.length < 2 || !a.text.trim() || s.blocked) return s;
      next.blocked = true;
      next.approved = false;
      if (s.fixed) next.tested = {};
      next.feedback = a.text.trim();
      next.confirmed = false;
      return log("You requested changes", next.feedback);
    case "fix":
      if (!s.feedback || s.fixed) return s;
      rebuild();
      next.fixed = true;
      next.targets["availability-api"] = {
        ...s.targets["availability-api"],
        check: "Passed",
      };
      return log(
        "Loaded a new API revision",
        "Two files changed. The earlier objection stays open until you resolve it. API CI passed on the new merged result.",
      );
    case "accept":
      if (!s.tested.concurrency || s.confirmed || (!s.fixed && s.feedback))
        return s;
      next.confirmed = true;
      return log(
        "You confirmed the result",
        "One booking, one rejection. Evidence recorded against this candidate.",
      );
    case "resolve":
      if (!s.blocked || !s.confirmed || !a.text.trim()) return s;
      next.blocked = false;
      return log("You resolved the blocker", a.text.trim());
    case "approve":
      if (!s.local || !ready || s.approved) return s;
      next.approved = true;
      return log(
        "You approved this local revision",
        "The controller can now integrate each branch.",
      );
    case "ci":
      if (s.targets[a.repo].merged) return s;
      next.targets[a.repo] = { ...s.targets[a.repo], check: a.check };
      return log(
        a.repo + " CI · " + a.check,
        "Tested result " +
          versions(s, a.repo).result +
          " for " +
          s.targets[a.repo].branch +
          ".",
      );
    case "retarget": {
      if (remaining.length !== 2 || !branches.includes(a.branch)) return s;
      const prev = s.targets[a.repo];
      rebuild();
      const base = (Number.parseInt(prev.base, 16) + 0x10eb + next.candidate)
        .toString(16)
        .slice(-7);
      next.targets[a.repo] = {
        ...prev,
        branch: a.branch,
        base,
        check: "Running",
      };
      return log(
        prev.branch === a.branch ? "Target advanced" : "Target changed",
        a.repo +
          " · " +
          prev.branch +
          " @ " +
          prev.base +
          " → " +
          a.branch +
          " @ " +
          base +
          ". Earlier test evidence is historical.",
      );
    }
    case "land":
      if (!canMerge || remaining[0] !== a.repo) return s;
      next.targets[a.repo] = { ...s.targets[a.repo], merged: true };
      return log(
        (s.local ? "Local" : routes[a.repo].host) + " merge recorded",
        a.repo +
          " → " +
          s.targets[a.repo].branch +
          " · " +
          versions(s, a.repo).result,
      );
  }
}

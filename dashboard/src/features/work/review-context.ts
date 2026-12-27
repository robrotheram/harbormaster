import type { LineReference } from "../file-viewer/file-code";
import type { Feature } from "../delivery/feature-api";
import { allowsDirectReview } from "../delivery/feature-queue";

type Changed = { path: string };
export type Thread = {
  finding?: string;
  fingerprint?: string;
  id: string;
  messages: {
    author: string;
    text: string;
    at: string;
    resolution?: boolean;
  }[];
  blocking?: boolean;
  resolved_by?: string;
  attempt: string;
  path?: string;
  version?: string;
  line?: LineReference;
};
export function reviewLocation(path: string, line?: LineReference) {
  return (
    path +
    (line
      ? ` · ${line.side === "before" ? "Old " : ""}L${line.start}${line.end !== line.start ? "–" + line.end : ""}`
      : "")
  );
}

export function featureReviewHold(
  feature: Feature | undefined,
  work: string,
  attempt?: string,
  version?: string,
) {
  if (!feature || allowsDirectReview(feature)) return;
  if (feature.freshness === "unavailable")
    return "The tested candidate could not be checked. Refresh review to try again.";
  if (feature.freshness === "conflict")
    return "Resolve the merge conflict and prepare a fresh candidate for testing.";
  // After one sibling integrates, the control plane can verify that the
  // combined trees still match and supply the remaining current versions.
  const tested = (feature.current_versions ?? feature.snapshot?.versions)?.[
    work
  ];
  if (
    feature.freshness === "stale" ||
    (tested && version && tested !== version)
  )
    return "The code or Main changed. Prepare a new candidate and test it again.";
  if (feature.stage === "building" || feature.stage === "changes_requested")
    return "The feature owner needs to prepare a test before approval.";
  if (feature.stage === "testing")
    return "The feature tester needs to record a passing result before approval.";
  if (
    feature.stage !== "accepted" ||
    !attempt ||
    feature.snapshot?.attempts[work] !== attempt
  )
    return "A passing feature test is required before approval or integration.";
}

// Match explicit paths and unambiguous filenames only. Never navigate to a
// target from the agent's text unless it's in this revision's change list.
export function reportedPaths(files: Changed[], report: string) {
  const paths = new Set(files.map((f) => f.path));
  const names = new Map<string, string | null>();
  for (const path of paths) {
    const name = path.split("/").at(-1)!;
    names.set(name, names.has(name) ? null : path);
  }
  const mentioned = new Set<string>();
  for (const token of report.matchAll(/`([^`\n]+)`|[\p{L}\p{N}_./-]+/gu)) {
    const value = (token[1] ?? token[0])
      .replace(/^\.\//, "")
      .replace(/[.,]+$/, "")
      .replace(/:\d+(?::\d+)?$/, "");
    const match = paths.has(value) ? value : names.get(value);
    if (match) mentioned.add(match);
  }
  return [...mentioned];
}

export function reviewSuggestions(
  threads: Thread[],
  attempt: string | undefined,
  version: string | undefined,
  files: Changed[],
) {
  const paths = new Set(files.map((f) => f.path));
  return threads.flatMap((t) => {
    if (t.resolved_by || !attempt || !t.messages[0]) return [];
    if (
      t.attempt !== attempt ||
      (t.version && t.version !== version) ||
      (t.path && (!version || version !== t.version || !paths.has(t.path)))
    ) {
      if (!t.blocking) return [];
      const location = t.path ? " · " + reviewLocation(t.path, t.line) : "";
      return ["Earlier revision" + location + " — " + t.messages[0].text];
    }
    if (!t.path) return [t.messages[0].text];
    return [reviewLocation(t.path, t.line) + " — " + t.messages[0].text];
  });
}

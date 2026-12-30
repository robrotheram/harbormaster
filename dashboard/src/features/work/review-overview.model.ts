import type { WorktreeReview } from "../project-files/api";
import type { FilePriority } from "./review-focus";
import type { ReviewSecurity } from "./review-security-scan";

const list = new Intl.ListFormat("en", { style: "long", type: "conjunction" });

export function changeSummary({ files = [], truncated }: WorktreeReview) {
  const groups = new Map<string, string[]>();
  const actions: Record<string, string> = {
    A: "Added",
    D: "Deleted",
    M: "Modified",
    T: "Changed the type of",
  };
  let added = 0;
  let deleted = 0;
  let complete = !truncated;
  for (const file of files) {
    const action = actions[file.status] ?? "Changed";
    const paths = groups.get(action) ?? [];
    paths.push(file.path);
    groups.set(action, paths);
    if (file.added == null || file.deleted == null) complete = false;
    else {
      added += file.added;
      deleted += file.deleted;
    }
  }
  const summary = Array.from(groups, ([action, paths]) => {
    if (files.length <= 5 || paths.length === 1)
      return action + " " + list.format(paths) + ".";
    const folders = new Map<string, number>();
    for (const path of paths) {
      const dir =
        path.slice(0, path.lastIndexOf("/") + 1) || "the project root";
      folders.set(dir, (folders.get(dir) ?? 0) + 1);
    }
    const sorted = [...folders].sort((a, b) => b[1] - a[1]);
    const scope = list.format(sorted.slice(0, 3).map(([dir]) => dir));
    return `${action} ${paths.length} files ${sorted.length > 3 ? "across " + sorted.length + " folders including" : "in"} ${scope}.`;
  });
  return {
    summary: summary.join(" "),
    lines: complete ? { added, deleted } : undefined,
  };
}

export function mergeRisk({
  conflicts = 0,
  blockers,
  hold,
  discussions,
  incomplete,
  attention,
  scan,
}: {
  conflicts?: number;
  blockers: number;
  hold?: string;
  discussions?: number;
  incomplete: boolean;
  attention?: FilePriority;
  scan?: Pick<ReviewSecurity, "counts" | "status">;
}) {
  const blocked = !!(conflicts || blockers || hold);
  const findings = scan?.counts.New ?? 0;
  const concerns = [
    conflicts &&
      `Resolve ${conflicts} merge conflict${conflicts === 1 ? "" : "s"}.`,
    blockers &&
      `Resolve ${blockers} blocking comment${blockers === 1 ? "" : "s"} before merging.`,
    hold,
    findings &&
      `Check ${findings} new security finding${findings === 1 ? "" : "s"}.`,
    !blockers &&
      discussions &&
      `${discussions} open discussion${discussions === 1 ? "" : "s"}.`,
    !blocked &&
      !findings &&
      attention &&
      `${attention.reason} · ${attention.path}`,
  ].filter(Boolean);
  if (concerns.length)
    return {
      blocked,
      label: blocked ? "On hold" : "Needs review",
      text: concerns.join(" "),
    };

  const missing = [
    incomplete && "the revision and review policy",
    discussions === undefined && "blocking comments",
    scan?.status !== "complete" && "security findings",
  ].filter((item): item is string => !!item);
  if (missing.length)
    return {
      blocked,
      label: "Checks incomplete",
      text: "Harbormaster could not yet verify " + list.format(missing) + ".",
    };
  return {
    blocked,
    label: "No blockers found",
    text: "No merge conflicts, blocking comments or new security findings were reported.",
  };
}

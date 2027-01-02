import type { Project } from "@/shared/types";
import type { Feature } from "../delivery/feature-api";
import type { Finding } from "./review-security.model";
import type { WorktreeReview } from "../project-files/api";
import { reportedPaths, type Thread } from "./review-context";

// A filename can rule out common media. Other selections still require
// a non-binary, revision-matched patch before starting a research task.
export function likelyBinary(path: string) {
  return /\.(woff2?|ttf|otf|eot|webp|avif|png|jpe?g|gif|ico|mp[34]|wav|webm|pdf|zip|wasm|jxl|flac|gz|tar|exe|dll|bin)$/i.test(
    path,
  );
}

type ChangedFile = NonNullable<WorktreeReview["files"]>[number];
type Inputs = {
  files: ChangedFile[];
  threads: Thread[];
  attempt?: string;
  version?: string;
  conflicts?: string[];
  feature?: Feature;
  rules?: Project["review_priorities"];
  findings?: Pick<Finding, "path" | "type" | "change" | "severity" | "line">[];
  truncated?: boolean;
  multiple?: boolean;
};

export type FilePriority = {
  path: string;
  rating?: number;
  reason: string;
  line?: number;
  reasons: string[];
  related: string[];
  category: number;
  inFeedback: boolean;
  feedback?: string;
  source: boolean;
  concern: boolean;
};

const labels = {
  generated: "Generated file changed",
  dependency: "Dependency file changed",
  asset: "Asset changed",
  documentation: "Documentation changed",
  test: "Test changed",
  source: "Application code changed",
  other: "File changed",
};

function fileKind(path: string): keyof typeof labels {
  if (
    /(^|\/)(generated|vendor|node_modules|dist|coverage)\/|\.(generated|min|pb)\.|\.map$/i.test(
      path,
    )
  )
    return "generated";
  if (
    /\.(lock|lockb)$|(^|\/)(package-lock\.json|pnpm-lock\.yaml|go\.sum)$/i.test(
      path,
    )
  )
    return "dependency";
  if (likelyBinary(path) || /\.(svg|bmp|tiff?)$/i.test(path)) return "asset";
  if (/\.(mdx?|rst|txt|adoc)$/i.test(path)) return "documentation";
  if (/(^|[./_-])(__tests__|tests?|spec)([./_-]|$)/i.test(path)) return "test";
  if (
    /\.(go|py|[cm]?[jt]sx?|css|html?|vue|svelte|rb|rs|java|kt|swift|cs|cc|cpp|c|h|php|sh|lua|exs?|dart|scala|clj|pl|m|r)$/i.test(
      path,
    )
  )
    return "source";
  return "other";
}

function relative({ repo, path }: ChangedFile, multiple: boolean) {
  return multiple && repo && path.startsWith(repo + "/")
    ? path.slice(repo.length + 1)
    : path;
}

// Try the relative path first, then an unambiguous filename in the same
// repository. Count both sides so one test never vouches for two sources.
function matchTests(files: ChangedFile[], multiple: boolean) {
  type Group = { sources: string[]; tests: string[] };
  const groups = new Map<string, Group>();
  const pairs = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const f of files) {
    const path = relative(f, multiple);
    const type = fileKind(path);
    const test = type === "test";
    if (!test && type !== "source") continue;
    const normalized = path
      .replace(/^(src|lib)\//, "")
      .replace(/(^|\/)(__tests__|tests?|spec)\//gi, "$1")
      .replace(/(^|\/)test_/i, "$1")
      .replace(/[._-](test|spec)(?=\.[^.]+$)/i, "");
    for (const [mode, name] of [
      ["path", normalized],
      ["name", normalized.split("/").at(-1)],
    ]) {
      const key = JSON.stringify([f.repo, mode, name]);
      const group = groups.get(key) ?? { sources: [], tests: [] };
      if (test) group.tests.push(f.path);
      else group.sources.push(f.path);
      groups.set(key, group);
    }
  }
  for (const { sources, tests } of groups.values()) {
    if (!tests.length || !sources.length) continue;
    if (sources.length === 1 && tests.length === 1) {
      pairs.set(sources[0], tests[0]);
      pairs.set(tests[0], sources[0]);
    } else for (const path of sources) ambiguous.add(path);
  }
  return { pairs, ambiguous };
}

// Only shared, revision-specific evidence raises the rating. Personal
// progress and conversations affect navigation separately.
export function reviewPriorities({
  files,
  threads,
  attempt,
  version,
  conflicts,
  feature,
  rules,
  findings,
  truncated,
  multiple = false,
}: Inputs) {
  const priorities = new Map<string, FilePriority>();
  const current = new Map(files.map((f) => [f.path, f]));
  const conflicted = new Set(conflicts);
  const failed = feature?.history?.findLast(
    (e) => e.action === "fail" && e.brief === feature.brief,
  );
  const feedback = new Set(reportedPaths(files, failed?.note ?? ""));
  const contracts = (feature?.contracts ?? []).map((text) =>
    reportedPaths(files, text),
  );
  const named = new Set(contracts.flat());
  const { pairs, ambiguous } = matchTests(truncated ? [] : files, multiple);
  const discussion = new Map<string, boolean>();
  for (const t of threads) {
    if (!t.path || t.resolved_by || !attempt || !version) continue;
    if (t.attempt !== attempt || t.version !== version) continue;
    discussion.set(t.path, !!(t.blocking || discussion.get(t.path)));
  }
  const security = new Map<
    string,
    { rating: number; reason: string; line?: number }[]
  >();
  for (const f of findings ?? []) {
    if (!f.path || f.change !== "New") continue;
    const rows = security.get(f.path) ?? [];
    if (f.type === "Secret")
      rows.push({
        rating: 5,
        line: f.line,
        reason: "Possible secret added" + (f.line ? " on line " + f.line : ""),
      });
    else if (f.severity === "Critical" || f.severity === "High")
      rows.push({
        rating: f.severity === "Critical" ? 5 : 4,
        line: f.line,
        reason:
          "New " +
          f.severity +
          (f.type === "Dependency" ? " vulnerability" : " finding"),
      });
    security.set(f.path, rows);
  }

  for (const file of files) {
    const { path, status, repo, added, deleted } = file;
    const local = relative(file, multiple);
    const kind = fileKind(local);
    const source = kind === "source";
    const test = kind === "test";
    const evidence = [...(security.get(path) ?? [])];
    const urgent = evidence.some((e) => e.rating === 5);
    const inFeedback = feedback.has(path);
    const concern =
      conflicted.has(path) || discussion.has(path) || !!evidence.length;
    const match = pairs.get(path);
    const related = new Set<string>();
    if (match) related.add(match);
    if (inFeedback) for (const p of feedback) related.add(p);
    if (named.has(path))
      for (const group of contracts) {
        if (group.includes(path)) for (const p of group) related.add(p);
      }
    related.delete(path);

    if (inFeedback)
      evidence.push({ rating: 4, reason: "Named in the failed test" });
    if (repo && feature?.services && !feature.services.includes(repo))
      evidence.push({ rating: 4, reason: "Repository marked unchanged" });
    if (named.has(path))
      evidence.push({ rating: 3, reason: "Named in the feature contract" });
    if (source || test || kind === "other") {
      if (
        /(^|[./_-])(auth(n|z|entication|orization)?|oauth|permissions?|polic(y|ies)|roles?|acl|rbac|access)([./_-]|$)/i.test(
          local,
        )
      )
        evidence.push({ rating: 3, reason: "Check access rules" });
      if (
        /(^|\/)(\.github\/workflows|\.gitlab-ci|ci|deploy|dockerfile|jenkinsfile)([./_-]|$)/i.test(
          local,
        )
      )
        evidence.push({ rating: 3, reason: "Build or deployment" });
      if (
        /(^|\/)(migrations?|schema|openapi|swagger|contracts?)([./_-]|$)|\.(proto|graphql|sql)$/i.test(
          local,
        )
      )
        evidence.push({ rating: 3, reason: "Check compatibility" });
    }
    if (status === "D" && (source || test))
      evidence.push({
        rating: 3,
        reason: test ? "Test deleted" : "Source file deleted",
      });
    if (
      source &&
      status !== "D" &&
      !truncated &&
      !ambiguous.has(path) &&
      (!match || current.get(match)?.status === "D") &&
      added !== undefined &&
      deleted !== undefined &&
      added + deleted >= 100
    )
      evidence.push({
        rating: 3,
        reason: added + deleted + " lines changed, no matching test changed",
      });
    for (const rule of rules ?? []) {
      if (rule.repo === "" && rule.path === ".") {
        evidence.push({
          rating: rule.priority,
          reason: "Project minimum rating",
        });
        continue;
      }
      if (rule.repo !== (repo ?? "")) continue;
      if (
        rule.path.endsWith("/")
          ? local.startsWith(rule.path)
          : local === rule.path
      )
        evidence.push({
          rating: rule.priority,
          reason: "Project priority for " + rule.path,
        });
    }
    evidence.sort((a, b) => b.rating - a.rating);
    const valid = !!path && !!status;
    const rating = valid
      ? (evidence[0]?.rating ?? (source || test ? 2 : 1))
      : undefined;
    const reasons = new Set<string>();
    if (conflicted.has(path)) reasons.add("Merge conflict");
    if (discussion.get(path)) reasons.add("Blocking comment");
    const category = conflicted.has(path)
      ? 0
      : discussion.get(path)
        ? 1
        : urgent
          ? 2
          : rating === 5
            ? 3
            : discussion.has(path)
              ? 4
              : 5;
    if (category === 4) reasons.add("Unresolved comments");
    for (const signal of evidence) reasons.add(signal.reason);
    if (category < 4 && discussion.get(path) === false)
      reasons.add("Unresolved comments");
    if (!valid) reasons.add("Change details unavailable");
    if (!reasons.size) reasons.add(labels[kind]);
    const allReasons = [...reasons];
    priorities.set(path, {
      path,
      rating,
      reason: allReasons[0],
      reasons: allReasons,
      line:
        allReasons[0] === evidence[0]?.reason ? evidence[0]?.line : undefined,
      related: [...related],
      category,
      inFeedback,
      feedback: inFeedback ? failed?.note : undefined,
      source,
      concern,
    });
  }
  return priorities;
}

export function reviewFocus(
  priorities: Map<string, FilePriority>,
  viewed: string[],
  paths?: string[],
) {
  // Recompute evidence but keep the reviewer's place until they reopen Suggested.
  if (paths) return paths.flatMap((path) => priorities.get(path) ?? []);
  const checked = new Set(viewed);
  const candidates = [...priorities.values()].filter(
    (row) => row.concern || !checked.has(row.path),
  );
  const suggested = candidates
    .filter((row) => row.concern || (row.rating ?? 0) >= 3)
    .sort(
      (a, b) =>
        a.category - b.category ||
        (a.category === 5 ? (b.rating ?? 0) - (a.rating ?? 0) : 0) ||
        Number(b.inFeedback) - Number(a.inFeedback),
    );
  if (suggested.length) return suggested.slice(0, 5);
  const first = candidates.find((row) => row.source && row.rating === 2);
  return first ? [first] : [];
}

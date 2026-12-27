import type { WorktreeReview } from "@/features/project-files/api";
import type { Thread } from "./review-context";

export const levels = ["Critical", "High", "Medium", "Low", "Unknown"] as const;
export const changes = ["New", "Existing", "Unknown", "Fixed"] as const;
export const kinds = ["Dependency", "Secret", "Configuration"] as const;

export type Finding = {
  id: string;
  severity: (typeof levels)[number];
  change: (typeof changes)[number];
  type: (typeof kinds)[number];
  name: string;
  rule: string;
  version?: string;
  repo: string;
  path?: string;
  line?: number;
  fix?: string;
  returned?: boolean;
};

export type ProjectScan = {
  version: string;
  status: "complete" | "partial" | "unavailable" | "running";
  findings?: Finding[];
  skipped?: string[];
  verified?: string[];
  scanner?: string;
};

// Only normalized fields enter the query cache, search index and draft actions.
// Even a mismatched worker release must not put a secret match into these fields.
export function normalizeScan(scan: ProjectScan, version: string) {
  if (
    !version ||
    scan?.version !== version ||
    !["complete", "partial", "unavailable", "running"].includes(scan.status) ||
    (scan.scanner !== undefined && typeof scan.scanner !== "string") ||
    !Array.isArray(scan.findings ?? []) ||
    !Array.isArray(scan.skipped ?? []) ||
    !Array.isArray(scan.verified ?? []) ||
    scan.verified?.some((path) => typeof path !== "string") ||
    scan.skipped?.some((s) => typeof s !== "string")
  )
    throw new Error("Cannot verify this security scan.");
  const findings = new Map<string, Finding>();
  for (const row of scan.findings ?? []) {
    if (
      !row?.id ||
      typeof row.id !== "string" ||
      !row.rule ||
      typeof row.rule !== "string" ||
      (row.path != null && typeof row.path !== "string") ||
      (row.line != null &&
        (!Number.isSafeInteger(row.line) || row.line <= 0)) ||
      (row.version != null && typeof row.version !== "string") ||
      (row.fix != null && typeof row.fix !== "string") ||
      (row.returned !== undefined && typeof row.returned !== "boolean") ||
      typeof row.repo !== "string" ||
      !levels.includes(row.severity) ||
      !changes.includes(row.change) ||
      !kinds.includes(row.type) ||
      (row.type !== "Secret" && (!row.name || typeof row.name !== "string"))
    )
      throw new Error("Cannot verify a security finding.");
    if (row.change === "Fixed" && scan.status !== "complete") continue;
    const { id, rule, repo, path, line, change, type, severity, returned } =
      row;
    const normalized: Finding = {
      id,
      rule,
      repo,
      path,
      line,
      change,
      type,
      severity,
      returned,
      ...(type === "Secret"
        ? { name: "Suspected secret" }
        : { name: row.name, version: row.version, fix: row.fix }),
    };
    const previous = findings.get(id);
    if (previous && JSON.stringify(previous) !== JSON.stringify(normalized))
      throw new Error("Conflicting security findings.");
    findings.set(id, normalized);
  }
  return {
    version,
    status: scan.status,
    scanner: scan.scanner,
    skipped: scan.skipped ?? [],
    verified: scan.status === "complete" ? (scan.verified ?? []) : [],
    findings:
      scan.status === "unavailable" ? [] : Array.from(findings.values()),
  };
}

function urgentFinding(f: Finding) {
  return (
    f.change === "New" && (f.severity === "Critical" || f.type === "Secret")
  );
}

export function summarizeFindings(findings: Finding[] = []) {
  const counts = { New: 0, Existing: 0, Unknown: 0, Fixed: 0 };
  const byPath = new Map<string, Finding[]>();
  const current: Finding[] = [];
  const urgent: Finding[] = [];
  for (const f of findings) {
    counts[f.change]++;
    if (f.change === "Fixed") continue;
    current.push(f);
    if (urgentFinding(f)) urgent.push(f);
    if (!f.path) continue;
    const rows = byPath.get(f.path);
    if (rows) rows.push(f);
    else byPath.set(f.path, [f]);
  }
  return { findings, current, urgent, counts, byPath };
}

export function warningText(urgent: Finding[]) {
  const secrets = urgent.filter((f) => f.type === "Secret").length;
  const critical = urgent.length - secrets;
  return [
    secrets && `${secrets} new suspected secret${secrets === 1 ? "" : "s"}`,
    critical && `${critical} new Critical finding${critical === 1 ? "" : "s"}`,
  ]
    .filter(Boolean)
    .join(" and ");
}

export const noFilters = { query: "", severity: "", type: "", change: "" };
export type Order = { key: "severity" | "change"; reverse: boolean };

export function findingRows(
  findings: Finding[],
  filters: typeof noFilters,
  order: Order,
  urgentOnly = false,
) {
  const fixed = !urgentOnly && filters.change === "Fixed";
  const scope = findings.filter((f) => (f.change === "Fixed") === fixed);
  const term = filters.query.trim().toLowerCase();
  const rows = scope
    .filter((f) => {
      if (urgentOnly) return urgentFinding(f);
      return (
        (!filters.severity || filters.severity === f.severity) &&
        (!filters.type || filters.type === f.type) &&
        (!filters.change || filters.change === f.change) &&
        (!term ||
          [f.name, f.version, f.rule, f.repo, f.path, f.type]
            .join(" ")
            .toLowerCase()
            .includes(term))
      );
    })
    .sort((a, b) => {
      const severity = levels.indexOf(a.severity) - levels.indexOf(b.severity);
      const change = changes.indexOf(a.change) - changes.indexOf(b.change);
      const direction = order.reverse ? -1 : 1;
      return (
        (order.key === "severity"
          ? direction * severity || change
          : direction * change || severity) ||
        a.repo.localeCompare(b.repo) ||
        (a.path || "").localeCompare(b.path || "") ||
        a.rule.localeCompare(b.rule) ||
        (a.line || 0) - (b.line || 0) ||
        a.id.localeCompare(b.id)
      );
    });
  return { rows, fixed, total: scope.length };
}

// A diff contains removed lines too. Fixed secrets must still be withheld.
export function excerptBlock(scan: ProjectScan | undefined, path: string) {
  if (
    scan?.findings?.some(
      (f) => f.type === "Secret" && (!f.path || f.path === path),
    )
  )
    return "Trivy flagged a suspected secret in the original or revised file";
  if (scan?.status !== "complete" || !scan.verified?.includes(path))
    return "Trivy could not check both sides of the diff for secrets";
  return "";
}

export function findingNotes(
  findings: Finding[],
  review: WorktreeReview,
  threads: Thread[],
  attempt: string,
) {
  const result: Record<string, Thread[]> = Object.create(null);
  const byId = new Map(findings.map((finding) => [finding.id, finding]));
  const files = new Map(review.files?.map((file) => [file.path, file]));
  for (const thread of threads) {
    const finding = thread.finding && byId.get(thread.finding);
    if (!finding || (thread.path && thread.path !== finding.path)) continue;
    const file = finding.path ? files.get(finding.path) : undefined;
    const identified = thread.path && thread.fingerprint && file?.fingerprint;
    if (
      identified
        ? file?.fingerprint !== thread.fingerprint ||
          (file.repo !== undefined && file.repo !== finding.repo)
        : thread.version !== review.version || thread.attempt !== attempt
    )
      continue;
    (result[finding.id] ??= []).push(thread);
  }
  return result;
}

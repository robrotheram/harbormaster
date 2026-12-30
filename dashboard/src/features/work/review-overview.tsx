import {
  ChartNoAxesColumn,
  Check,
  ChevronDown,
  ChevronRight,
  FileCode2,
  Files,
  LockKeyhole,
  Shield,
  ShieldAlert,
  TextAlignStart,
  type LucideIcon,
} from "lucide-react";
import type { ComponentProps, ReactNode, Ref } from "react";
import { Button } from "@/components/ui/button";
import type { WorktreeReview } from "../project-files/api";
import { PriorityRating, ReviewMessage } from "./review-brief";
import type { FilePriority } from "./review-focus";
import { AgentReviewButton } from "./review-guide";
import {
  coverage,
  ReviewScanButton,
  ReviewSecurityTable,
  ReviewSecurityWarning,
} from "./review-security";
import { findingRows, noFilters } from "./review-security.model";
import type { ReviewSecurity } from "./review-security-scan";
import { RepositoryResults } from "./repository-results";
import { changeSummary, mergeRisk } from "./review-overview.model";
import "./review-overview.css";

function ReviewSection({
  ref,
  icon: Icon,
  title,
  detail,
  children,
}: {
  ref?: Ref<HTMLDetailsElement>;
  icon: LucideIcon;
  title: string;
  detail?: ReactNode;
  children: ReactNode;
}) {
  return (
    <details ref={ref} className="review-section" open>
      <summary>
        <ChevronDown aria-hidden />
        <Icon aria-hidden />
        <strong>{title}</strong>
        {detail}
      </summary>
      <div>{children}</div>
    </details>
  );
}

function scanSummary({
  status,
  reason,
  counts,
  findings,
  scanner,
}: ReviewSecurity) {
  if (reason) return reason;
  const name = scanner || "Trivy";
  if (status === "running")
    return findings.length
      ? `${name} · Showing previous results`
      : `${name} · Checking this revision…`;
  if (status === "complete" && !findings.length)
    return `${name} · No findings in the checks that ran.`;
  return [
    name,
    counts.New + " new",
    counts.Existing + " existing",
    counts.Unknown && counts.Unknown + " unknown",
    counts.Fixed && counts.Fixed + " fixed",
    status === "partial" && "Counts are provisional",
  ]
    .filter(Boolean)
    .join(" · ");
}

export type SecurityReport = "summary" | "all" | "urgent";

export function SecurityCard({
  ref,
  report,
  onReport,
  ...table
}: ComponentProps<typeof ReviewSecurityTable> & {
  ref: Ref<HTMLDetailsElement>;
  report: SecurityReport;
  onReport: (report: SecurityReport) => void;
}) {
  const { scan, paths, onFile } = table;
  const { status, reason, findings } = scan;
  const skipped = reason ? scan.skipped.slice(1) : scan.skipped;
  const expanded = report !== "summary" && findings.length > 0;
  const preview = expanded
    ? []
    : findingRows(findings, noFilters, {
        key: "change",
        reverse: false,
      }).rows.slice(0, 3);
  return (
    <section aria-label="Security">
      <ReviewSection
        ref={ref}
        icon={scan.urgent.length ? ShieldAlert : Shield}
        title="Security"
        detail={<span role="status">{coverage[status]}</span>}
      >
        <p role="status">{scanSummary(scan)}</p>
        {!!skipped.length && (
          <details className="text-xs text-muted-foreground">
            <summary className="w-fit cursor-pointer">
              Skipped checks or inputs ({skipped.length})
            </summary>
            <ul className="mt-1 list-disc pl-5">
              {skipped.map((entry, i) => (
                <li key={i}>{entry}</li>
              ))}
            </ul>
          </details>
        )}
        {report !== "urgent" && (
          <ReviewSecurityWarning
            scan={scan}
            onOpen={() => onReport("urgent")}
          />
        )}
        <div className="flex flex-wrap items-center gap-2">
          <ReviewScanButton scan={scan} />
          {!!findings.length && (
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={expanded}
              onClick={() => onReport(expanded ? "summary" : "all")}
            >
              {expanded ? "Hide report" : "View report"}
              {expanded ? (
                <ChevronDown aria-hidden />
              ) : (
                <ChevronRight aria-hidden />
              )}
            </Button>
          )}
        </div>
        {expanded && (
          <ReviewSecurityTable {...table} urgentOnly={report === "urgent"} />
        )}
        {preview.map((finding) => {
          const { id, path, line, severity, change, name, rule } = finding;
          const location = path && (
            <bdi className="font-mono text-xs">
              {path}
              {line ? ":" + line : ""}
            </bdi>
          );
          return (
            <div key={id} className="review-finding">
              <strong className={"sf-severity sf-" + severity}>
                {severity}
              </strong>
              <span>
                {name} · {rule}
              </span>
              <span className="text-xs text-muted-foreground">{change}</span>
              {path && paths.has(path) ? (
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => onFile(finding)}
                >
                  {location}
                </Button>
              ) : (
                location
              )}
            </div>
          );
        })}
      </ReviewSection>
    </section>
  );
}

export function ReviewOverview({
  data,
  project,
  work,
  attempt,
  agentReply,
  refreshing,
  priorities,
  suggestions,
  viewed,
  showRatings,
  blockers,
  discussions,
  hold,
  policyReady,
  scan,
  securityCard,
  visible,
  onFile,
}: {
  data: WorktreeReview;
  project: string;
  work: string;
  attempt?: string;
  agentReply: string;
  refreshing: boolean;
  priorities: Map<string, FilePriority>;
  suggestions: FilePriority[];
  viewed: ReadonlySet<string>;
  showRatings: boolean;
  blockers: number;
  discussions?: number;
  hold?: string;
  policyReady: boolean;
  scan?: ReviewSecurity;
  securityCard: ReactNode;
  visible: boolean;
  onFile: (path: string) => void;
}) {
  const files = data.files ?? [];
  const { version, truncated } = data;
  const { summary, lines } = changeSummary(data);
  const candidates = [...priorities.values()];
  const shortlist = suggestions.length
    ? suggestions
    : candidates.filter((row) => !viewed.has(row.path)).slice(0, 5);
  const risk = mergeRisk({
    blockers,
    discussions,
    hold,
    scan,
    incomplete: !!truncated || !policyReady,
    conflicts: data.conflicts?.length,
    attention: candidates.find((row) => (row.rating ?? 0) >= 3),
  });
  return (
    <section
      className="review-overview"
      aria-label="AI review"
      hidden={!visible}
    >
      <div className="review-overview-content">
        <RepositoryResults data={data} />
        <ReviewSection
          icon={TextAlignStart}
          title="Summary"
          detail={
            <span>
              Revision <code title={version}>{version.slice(0, 8)}</code>
            </span>
          }
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <strong>
              {files.length} {files.length === 1 ? "file" : "files"} changed
            </strong>
            {lines && (
              <span className="flex gap-2 font-mono text-xs">
                <span className="file-additions">+{lines.added}</span>
                <span className="file-removals">−{lines.deleted}</span>
              </span>
            )}
          </div>
          <p>{summary}</p>
          {truncated && (
            <p role="status">Only part of the change list is available.</p>
          )}
          {agentReply && (
            <div className="grid min-w-0 gap-1">
              <h3 className="flex items-center gap-2">
                Agent reply{" "}
                <span className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground">
                  <LockKeyhole aria-hidden /> Private
                </span>
              </h3>
              <ReviewMessage answer={agentReply} />
            </div>
          )}
          {visible && attempt && scan && (
            <AgentReviewButton
              inline
              project={project}
              work={work}
              version={version}
              attempt={attempt}
              paths={[
                ...new Set([
                  ...shortlist.map((row) => row.path),
                  ...priorities.keys(),
                ]),
              ]}
              running={false}
              refreshing={refreshing}
            />
          )}
        </ReviewSection>
        <ReviewSection
          icon={ChartNoAxesColumn}
          title="Merge risk"
          detail={<span data-blocked={risk.blocked}>{risk.label}</span>}
        >
          <p>{risk.text}</p>
        </ReviewSection>
        {securityCard}
        <ReviewSection
          icon={Files}
          title="Files to inspect"
          detail={
            <span>
              {viewed.size} of {files.length} viewed
            </span>
          }
        >
          {shortlist.map((row) => (
            <Button
              variant="ghost"
              className="review-inspect"
              key={row.path}
              onClick={() => onFile(row.path)}
            >
              {viewed.has(row.path) ? (
                <Check aria-label="Viewed" />
              ) : (
                <FileCode2 aria-hidden />
              )}
              <span className="grid min-w-0 flex-1 gap-1">
                <bdi className="font-mono text-[13px]">{row.path}</bdi>
                <span className="font-normal text-muted-foreground">
                  {row.reasons.join(" · ")}
                </span>
              </span>
              <PriorityRating priority={row} show={showRatings} />
              <ChevronRight aria-hidden />
            </Button>
          ))}
          {!shortlist.length && (
            <p>You’ve viewed every file in this revision.</p>
          )}
        </ReviewSection>
      </div>
    </section>
  );
}

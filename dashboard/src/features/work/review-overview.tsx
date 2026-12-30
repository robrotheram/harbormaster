import {
  ChartNoAxesColumn,
  Check,
  ChevronDown,
  ChevronRight,
  FileCode2,
  Files,
  LockKeyhole,
  Shield,
  TextAlignStart,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { WorktreeReview } from "../project-files/api";
import { PriorityRating, ReviewMessage } from "./review-brief";
import type { FilePriority } from "./review-focus";
import { AgentReviewButton } from "./review-guide";
import { coverage, ReviewScanButton } from "./review-security";
import { findingRows, noFilters, type Finding } from "./review-security.model";
import type { ReviewSecurity } from "./review-security-scan";
import { RepositoryResults } from "./repository-results";
import { changeSummary, mergeRisk } from "./review-overview.model";
import "./review-overview.css";

function ReviewSection({
  icon: Icon,
  title,
  detail,
  children,
}: {
  icon: LucideIcon;
  title: string;
  detail?: ReactNode;
  children: ReactNode;
}) {
  return (
    <details className="review-section" open>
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

function SecuritySummary({
  scan,
  paths,
  onFinding,
  onOpen,
}: {
  scan: ReviewSecurity;
  paths: ReadonlySet<string>;
  onFinding: (finding: Finding) => void;
  onOpen: () => void;
}) {
  const { status, counts, current } = scan;
  const { rows } = findingRows(scan.findings, noFilters, {
    key: "change",
    reverse: false,
  });
  return (
    <ReviewSection
      icon={Shield}
      title="Security"
      detail={<span>{coverage[status]}</span>}
    >
      <p role="status">
        {scan.reason ?? (
          <>
            {scan.scanner || "Trivy"} ·{" "}
            {status === "running"
              ? current.length
                ? "Showing previous results"
                : "Checking this revision…"
              : status === "complete" && !current.length && !counts.Fixed
                ? "No findings in the checks that ran."
                : [
                    counts.New + " new",
                    counts.Existing + " existing",
                    counts.Unknown && counts.Unknown + " unknown",
                    counts.Fixed && counts.Fixed + " fixed",
                    status === "partial" && "Counts are provisional",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
          </>
        )}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <ReviewScanButton scan={scan} />
        <Button size="sm" variant="ghost" onClick={onOpen}>
          View report <ChevronRight aria-hidden />
        </Button>
      </div>
      {rows.slice(0, 3).map((finding) => {
        const { id, path, line, severity, change, name, rule } = finding;
        const location = path && (
          <bdi className="font-mono text-xs">
            {path}
            {line ? ":" + line : ""}
          </bdi>
        );
        return (
          <div key={id} className="review-finding">
            <strong className={"sf-severity sf-" + severity}>{severity}</strong>
            <span>
              {name} · {rule}
            </span>
            <span className="text-xs text-muted-foreground">{change}</span>
            {path && paths.has(path) ? (
              <Button
                variant="link"
                size="sm"
                onClick={() => onFinding(finding)}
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
  securityPaths,
  onSecurity,
  onFinding,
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
  securityPaths: ReadonlySet<string>;
  onSecurity: () => void;
  onFinding: (finding: Finding) => void;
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
    <section className="review-overview" aria-label="AI review">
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
          {attempt && scan && (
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
        {scan && (
          <SecuritySummary
            scan={scan}
            paths={securityPaths}
            onOpen={onSecurity}
            onFinding={onFinding}
          />
        )}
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

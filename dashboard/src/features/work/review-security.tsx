import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  MessageSquare,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { Thread } from "./review-context";
import {
  changes,
  findingRows,
  kinds,
  levels,
  noFilters,
  warningText,
  type Finding,
  type Order,
} from "./review-security.model";
import type { ReviewSecurity } from "./review-security-scan";
import "./review-security.css";

export type ActionKind = "changes" | "task" | "instructions" | "discuss";

export const coverage = {
  complete: "Scan complete",
  running: "Scanning…",
  unavailable: "Scan unavailable",
  partial: "Scan incomplete",
};

export function ReviewScanButton({ scan }: { scan: ReviewSecurity }) {
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={!scan.canRescan}
      onClick={scan.rescan}
    >
      <RefreshCw aria-hidden />{" "}
      {scan.status === "unavailable" ? "Retry scan" : "Rescan"}
    </Button>
  );
}

export function ReviewSecurityStatus({
  scan,
  onOpen,
  active,
}: {
  scan: ReviewSecurity;
  onOpen?: () => void;
  active?: boolean;
}) {
  const { status, current, scanner, reason } = scan;
  const skipped = reason ? scan.skipped.slice(1) : scan.skipped;
  if (onOpen)
    return (
      <Button
        size="sm"
        variant="ghost"
        className="sf-toggle"
        aria-pressed={!!active}
        onClick={onOpen}
      >
        {status === "running" ? (
          <RefreshCw className="motion-safe:animate-spin" aria-hidden />
        ) : scan.urgent.length || status !== "complete" ? (
          <ShieldAlert aria-hidden />
        ) : (
          <Shield aria-hidden />
        )}
        Security
        {(status === "complete" || status === "partial") && (
          <span className="review-total">{current.length}</span>
        )}
        {status !== "complete" && (
          <span className="sf-coverage">{coverage[status]}</span>
        )}
      </Button>
    );
  return (
    <div className="sf-scan">
      <span role="status">
        {scanner || "Trivy"} · {coverage[status]}
        {reason && <span className="block text-foreground">{reason}</span>}
        {status === "partial" && " · Counts are provisional"}
        {status === "running" &&
          !!current.length &&
          " · Showing previous results"}
      </span>
      <ReviewScanButton scan={scan} />
      {!!skipped.length && (
        <details>
          <summary>Skipped checks or inputs ({skipped.length})</summary>
          <ul>
            {skipped.map((entry, i) => (
              <li key={i}>{entry}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

export function ReviewSecurityWarning({
  scan,
  onOpen,
  showCoverage,
}: {
  scan: ReviewSecurity;
  onOpen: () => void;
  showCoverage?: boolean;
}) {
  const warning = warningText(scan.urgent);
  return (
    <>
      {warning && (
        <div role="alert">
          <Button
            variant="ghost"
            className="sf-warning"
            onClick={onOpen}
            type="button"
          >
            <ShieldAlert aria-hidden />
            <span>Trivy found {warning}</span>
            <ChevronRight aria-hidden />
          </Button>
        </div>
      )}
      {showCoverage && scan.status !== "complete" && (
        <p role="status" className="sf-coverage">
          Trivy · {coverage[scan.status]}
        </p>
      )}
    </>
  );
}

type Props = {
  scan: ReviewSecurity;
  paths: ReadonlySet<string>;
  visible: boolean;
  canRequest: boolean;
  canCreate?: boolean;
  canInstruct?: boolean;
  canDiscuss?: boolean;
  filePath?: string;
  focusId?: string;
  urgentOnly?: boolean;
  onClearUrgent: () => void;
  onFile: (finding: Finding) => void;
  onAction: (kind: ActionKind, rows: Finding[], draft?: string) => void;
  notes?: Record<string, Thread[]>;
  onThread?: (thread: Thread) => void;
};

function remedy(f: Finding) {
  if (f.type === "Secret")
    return f.change === "Fixed" ? "Check rotation" : "Remove and rotate";
  if (!f.fix) return "No fix reported";
  if (f.type !== "Dependency" || !/^v?\d/.test(f.fix)) return f.fix;
  return (f.change === "Fixed" ? "Fixed in " : "Upgrade to ") + f.fix;
}

function location(f: Finding) {
  return (
    (f.path || "No file location") + (f.path && f.line ? ":" + f.line : "")
  );
}

function Location({
  f,
  changed,
  onFile,
}: {
  f: Finding;
  changed: boolean;
  onFile: Props["onFile"];
}) {
  return (
    <>
      {changed && f.change !== "Fixed" ? (
        <Button
          variant="link"
          size="sm"
          className="sf-link"
          aria-label={`Open ${location(f)} for ${f.rule}`}
          onClick={() => onFile(f)}
        >
          {location(f)}
        </Button>
      ) : (
        <span className={f.path ? "sf-path" : ""}>{location(f)}</span>
      )}
      <span className="sf-meta">
        {f.repo || "Project root"}
        {f.path && !changed && " · Unchanged file"}
      </span>
    </>
  );
}

function Discuss({ f, onAction }: { f: Finding; onAction: Props["onAction"] }) {
  const target = `${f.rule} · ${f.repo || "Project root"} · ${location(f)}`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline">
          <MessageSquare aria-hidden /> Discuss <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {["Comment", "Possible false positive", "Accepted risk"].map(
          (label) => (
            <DropdownMenuItem
              key={label}
              onSelect={() =>
                onAction(
                  "discuss",
                  [f],
                  (label === "Comment" ? "" : label + " · ") + target + "\n",
                )
              }
            >
              {label}
            </DropdownMenuItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const pageSize = 25;

export function ReviewSecurityTable(props: Props) {
  return (
    <Findings
      key={JSON.stringify([props.scan.version, props.filePath])}
      {...props}
    />
  );
}

function Findings({
  scan,
  paths,
  visible,
  canRequest,
  canCreate,
  canInstruct,
  canDiscuss,
  filePath,
  focusId,
  urgentOnly,
  onClearUrgent,
  onFile,
  onAction,
  notes,
  onThread,
}: Props) {
  const compact = filePath !== undefined;
  const findings = compact ? (scan.byPath.get(filePath) ?? []) : scan.findings;
  const urgent = !compact && !!urgentOnly;
  const [filters, setFilters] = useState(noFilters);
  const [order, setOrder] = useState<Order>({
    key: "severity",
    reverse: false,
  });
  const [page, setPage] = useState<number>();
  const [selected, setSelected] = useState<string[]>([]);
  const [expanded, setExpanded] = useState("");
  const details = useRef<HTMLDetailsElement>(null);
  const target = useRef<HTMLButtonElement>(null);
  const {
    rows: matches,
    total,
    fixed,
  } = useMemo(
    () => findingRows(findings, filters, order, urgent),
    [findings, filters, order, urgent],
  );
  const pages = Math.ceil(matches.length / pageSize);
  const focusPage = focusId
    ? Math.floor(matches.findIndex((f) => f.id === focusId) / pageSize)
    : 0;
  const current = Math.max(0, Math.min(page ?? focusPage, pages - 1));
  const rows = matches.slice(current * pageSize, (current + 1) * pageSize);
  const actionable = scan.status === "complete" || scan.status === "partial";
  const selectable =
    actionable && !fixed && (canRequest || canCreate || canInstruct);
  const chosen = rows.filter((f) => selected.includes(f.id));

  useEffect(() => {
    setSelected((values) => (values.length ? [] : values));
    setExpanded("");
  }, [findings, urgent, visible, actionable]);

  useEffect(() => {
    if (urgent) {
      setFilters(noFilters);
      setPage(0);
    }
  }, [urgent]);

  useEffect(() => {
    if (!visible || !focusId) return;
    if (details.current) details.current.open = true;
    target.current?.focus();
  }, [focusId, visible]);

  function openFile(f: Finding) {
    setSelected([]);
    onFile(f);
  }
  function changePage(next: number) {
    setSelected([]);
    setExpanded("");
    setPage(next);
  }
  const filtered = urgent || Object.values(filters).some(Boolean);
  const update = (next: typeof noFilters) => {
    setFilters(next);
    changePage(0);
    if (urgent) onClearUrgent();
  };
  const sort = (key: Order["key"], title: string) => {
    const Icon =
      order.key !== key ? ArrowUpDown : order.reverse ? ArrowUp : ArrowDown;
    return (
      <Button
        variant="ghost"
        size="sm"
        className="sf-sort"
        aria-label={"Sort by " + key}
        onClick={() => {
          changePage(0);
          setOrder({ key, reverse: order.key === key && !order.reverse });
        }}
      >
        {title} <Icon aria-hidden="true" />
      </Button>
    );
  };
  const direction = order.reverse ? "ascending" : "descending";
  if (compact && !total) return null;
  if (!findings.length && scan.status !== "complete") return null;

  const table = (
    <>
      {selectable && !!chosen.length && (
        <div className="sf-actions">
          <strong role="status">{chosen.length} selected</strong>
          {canRequest && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => onAction("changes", chosen)}
            >
              Request changes
            </Button>
          )}
          {canCreate && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => onAction("task", chosen)}
            >
              Create task
            </Button>
          )}
          {canInstruct && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => onAction("instructions", chosen)}
            >
              Draft instructions
            </Button>
          )}
        </div>
      )}
      <Table
        aria-label={compact ? "Findings in this file" : "Security findings"}
        className="sf-table"
      >
        <TableHeader>
          <TableRow>
            {selectable && (
              <TableHead className="sf-check">
                <Checkbox
                  aria-label="Select page"
                  disabled={!rows.length}
                  checked={
                    chosen.length
                      ? chosen.length === rows.length || "indeterminate"
                      : false
                  }
                  onCheckedChange={(checked) =>
                    setSelected(checked ? rows.map((f) => f.id) : [])
                  }
                />
              </TableHead>
            )}
            <TableHead
              className="sf-level"
              scope="col"
              aria-sort={order.key === "severity" ? direction : "none"}
            >
              {sort("severity", "Severity")}
            </TableHead>
            <TableHead scope="col">
              <div className="sf-column">
                Finding
                <span className="sf-inline-change">
                  {sort("change", "Change")}
                </span>
              </div>
            </TableHead>
            {!compact && (
              <TableHead scope="col" className="sf-place">
                Location
              </TableHead>
            )}
            <TableHead
              className="sf-change"
              scope="col"
              aria-sort={order.key === "change" ? direction : "none"}
            >
              {sort("change", "Change")}
            </TableHead>
            <TableHead scope="col" className="sf-fix">
              Fix
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((f) => {
            const label = `${f.name}, ${f.rule}, ${location(f)}`;
            const open = expanded === f.id;
            const picked = selected.includes(f.id);
            const tagged = notes?.[f.id] ?? [];
            const changed = !!f.path && paths.has(f.path);
            const state = (
              <span className={"sf-state sf-" + f.change}>{f.change}</span>
            );
            return (
              <Fragment key={f.id}>
                <TableRow data-picked={picked || focusId === f.id || undefined}>
                  {selectable && (
                    <TableCell className="sf-check">
                      <Checkbox
                        aria-label={"Select " + label}
                        checked={picked}
                        onCheckedChange={(checked) =>
                          setSelected(
                            checked
                              ? [...selected, f.id]
                              : selected.filter((id) => id !== f.id),
                          )
                        }
                      />
                    </TableCell>
                  )}
                  <TableCell>
                    <span className={"sf-severity sf-" + f.severity}>
                      {f.severity}
                    </span>
                    <span className="sf-inline-change">{state}</span>
                  </TableCell>
                  <TableCell>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="sf-entry"
                      aria-label={"Details for " + label}
                      aria-expanded={open}
                      ref={focusId === f.id ? target : undefined}
                      onClick={() => setExpanded(open ? "" : f.id)}
                    >
                      <ChevronRight aria-hidden="true" />
                      <span>{f.name}</span>
                      {!!tagged.length && (
                        <MessageSquare aria-label="Has discussion" />
                      )}
                    </Button>
                    <span className="sf-meta sf-reference">
                      {f.version || f.type} · {f.rule}
                      {compact && f.line && changed && (
                        <Button
                          variant="link"
                          size="sm"
                          className="sf-link ml-2"
                          onClick={() => openFile(f)}
                        >
                          Line {f.line}
                        </Button>
                      )}
                    </span>
                    {!compact && (
                      <div className="sf-inline-place">
                        <Location f={f} onFile={openFile} changed={changed} />
                      </div>
                    )}
                  </TableCell>
                  {!compact && (
                    <TableCell className="sf-place">
                      <Location f={f} onFile={openFile} changed={changed} />
                    </TableCell>
                  )}
                  <TableCell className="sf-change">{state}</TableCell>
                  <TableCell className="sf-fix">{remedy(f)}</TableCell>
                </TableRow>
                {open && (
                  <TableRow className="sf-expanded">
                    <TableCell
                      colSpan={5 - Number(compact) + Number(selectable)}
                    >
                      <dl>
                        <div>
                          <dt>
                            {f.type === "Dependency" ? "Advisory" : "Rule"}
                          </dt>
                          <dd>{f.rule}</dd>
                        </div>
                        <div>
                          <dt>Location</dt>
                          <dd>
                            {f.repo || "Project root"} · {location(f)}
                          </dd>
                        </div>
                        <div>
                          <dt>Fix</dt>
                          <dd>{remedy(f)}</dd>
                        </div>
                      </dl>
                      {f.returned && (
                        <p>
                          <strong>Returned</strong> · Fixed in the previous scan
                        </p>
                      )}
                      {tagged.map((thread) => (
                        <div key={thread.id} className="sf-note">
                          <p>{thread.messages[0]?.text}</p>
                          {onThread && (
                            <Button
                              size="sm"
                              variant="link"
                              onClick={() => onThread(thread)}
                            >
                              {thread.resolved_by
                                ? "Resolved discussion"
                                : thread.blocking
                                  ? "Blocking discussion"
                                  : "Open discussion"}
                            </Button>
                          )}
                        </div>
                      ))}
                      {!fixed && actionable && canDiscuss && (
                        <Discuss f={f} onAction={onAction} />
                      )}
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
      {pages > 1 && (
        <div className="sf-pager">
          <Button
            size="sm"
            variant="outline"
            disabled={!current}
            onClick={() => changePage(current - 1)}
          >
            Previous
          </Button>
          <span role="status">
            Page {current + 1} of {pages}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={current + 1 >= pages}
            onClick={() => changePage(current + 1)}
          >
            Next
          </Button>
        </div>
      )}
      {!rows.length && (
        <p className="sf-empty" role="status">
          {filtered
            ? "No matches for these filters"
            : "No findings in scanned files"}
        </p>
      )}
    </>
  );
  if (compact)
    return (
      <details
        ref={details}
        className="sf sf-compact"
        onToggle={(e) => {
          if (!e.currentTarget.open) setSelected([]);
        }}
      >
        <summary>Security findings ({total})</summary>
        {table}
      </details>
    );
  return (
    <div className="sf">
      <div className="sf-filters">
        <div className="sf-search">
          <Search aria-hidden="true" />
          <Input
            type="search"
            value={filters.query}
            placeholder="Search findings or files"
            aria-label="Search findings"
            onChange={(e) => update({ ...filters, query: e.target.value })}
          />
        </div>
        <NativeSelect
          aria-label="Severity"
          value={filters.severity}
          onChange={(e) => update({ ...filters, severity: e.target.value })}
        >
          <option value="">All severities</option>
          {levels.map((l) => (
            <option key={l}>{l}</option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label="Type"
          value={filters.type}
          onChange={(e) => update({ ...filters, type: e.target.value })}
        >
          <option value="">All types</option>
          {kinds.map((k) => (
            <option key={k}>{k}</option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label="Change"
          value={filters.change}
          onChange={(e) => update({ ...filters, change: e.target.value })}
        >
          <option value="">All current</option>
          {changes.map((c) => (
            <option key={c} value={c}>
              {c} ({scan.counts[c]})
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="sf-stats">
        {filtered ? (
          <>
            <span role="status">
              {matches.length} of {total}{" "}
              {urgent ? "· New urgent findings" : fixed ? "fixed" : "current"}
            </span>
            <Button variant="link" size="sm" onClick={() => update(noFilters)}>
              Clear filters
            </Button>
          </>
        ) : (
          <span role="status">
            {scan.counts.New} new · {scan.counts.Existing} existing ·{" "}
            {scan.counts.Unknown} unknown
          </span>
        )}
      </div>
      {table}
    </div>
  );
}

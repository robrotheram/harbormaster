import { Fragment, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronRight,
  MessageSquare,
  Search,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import type { Finding } from "./model";
import "./security.css";

type Props = {
  findings: Finding[];
  visible: boolean;
  canRequest: boolean;
  fileId?: string;
  focusId?: string;
  urgentOnly?: boolean;
  onClearUrgent: () => void;
  onFile: (finding: Finding) => void;
  onAction: (
    kind: "changes" | "task" | "instructions" | "discuss",
    rows: Finding[],
  ) => void;
  notes: Record<string, string[]>;
};

const levels = ["Critical", "High", "Medium", "Low"];
const changes = ["New", "Existing", "Unknown", "Fixed"];
const kinds = ["Dependency", "Secret", "Configuration"];
const initial = { query: "", severity: "", type: "", change: "" };

function remedy(f: Finding) {
  if (f.type !== "Dependency" || !/^\d/.test(f.fix)) return f.fix;
  return (f.change === "Fixed" ? "Fixed in " : "Upgrade to ") + f.fix;
}

function Location({ f, onFile }: { f: Finding; onFile: Props["onFile"] }) {
  const location =
    (f.path ?? "No file location") + (f.line ? ":" + f.line : "");
  return (
    <>
      {f.fileId && f.change !== "Fixed" ? (
        <Button
          variant="link"
          size="sm"
          className="sf-link"
          aria-label={`Open ${f.path} for ${f.id}`}
          onClick={() => onFile(f)}
        >
          {location}
        </Button>
      ) : (
        <span className={f.path ? "sf-path" : ""}>{location}</span>
      )}
      <span className="sf-meta">
        {f.repo}
        {f.path && !f.fileId && " · Unchanged file"}
      </span>
    </>
  );
}

export function SecurityTable({
  findings,
  visible,
  canRequest,
  fileId,
  focusId,
  urgentOnly,
  onClearUrgent,
  onFile,
  onAction,
  notes,
}: Props) {
  const compact = fileId !== undefined;
  const urgent = !compact && urgentOnly;
  const [filters, setFilters] = useState(initial);
  const [order, setOrder] = useState({ key: "severity", reverse: false });
  const [selected, setSelected] = useState<string[]>([]);
  const [expanded, setExpanded] = useState("");
  const details = useRef<HTMLDetailsElement>(null);
  const target = useRef<HTMLButtonElement>(null);
  const revision = findings.map((f) => f.id + f.change).join("|");

  useEffect(() => {
    setSelected([]);
    setExpanded("");
  }, [revision, fileId, urgent, visible]);

  useEffect(() => {
    if (urgent) setFilters(initial);
  }, [urgent]);

  useEffect(() => {
    if (!focusId || !target.current) return;
    if (details.current) details.current.open = true;
    target.current.focus();
  }, [focusId, fileId]);

  const status = (change: string) =>
    findings.filter((f) => f.change === change).length;
  const scope = findings.filter((f) =>
    compact
      ? f.fileId === fileId && f.change !== "Fixed"
      : (f.change === "Fixed") === (filters.change === "Fixed"),
  );
  const term = filters.query.trim().toLowerCase();
  const rows = scope
    .filter((f) => {
      if (urgent)
        return (
          f.change === "New" &&
          (f.severity === "Critical" || f.type === "Secret")
        );
      return (
        (!filters.severity || filters.severity === f.severity) &&
        (!filters.type || filters.type === f.type) &&
        (!filters.change || filters.change === f.change) &&
        [f.name, f.version, f.id, f.repo + "/" + (f.path ?? ""), f.type]
          .join(" ")
          .toLowerCase()
          .includes(term)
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
        a.id.localeCompare(b.id)
      );
    });
  const chosen = rows.filter((f) => selected.includes(f.id));
  function openFile(f: Finding) {
    setSelected([]);
    onFile(f);
  }
  const fixed = filters.change === "Fixed";
  const filtered = urgent || Object.values(filters).some(Boolean);
  const update = (next: typeof initial) => {
    setFilters(next);
    setSelected([]);
    setExpanded("");
    if (urgent) onClearUrgent();
  };
  const sort = (key: "severity" | "change", title: string) => {
    const Icon =
      order.key !== key ? ArrowUpDown : order.reverse ? ArrowUp : ArrowDown;
    return (
      <Button
        variant="ghost"
        size="sm"
        className="sf-sort"
        aria-label={"Sort by " + key}
        onClick={() =>
          setOrder({ key, reverse: order.key === key && !order.reverse })
        }
      >
        {title} <Icon aria-hidden="true" />
      </Button>
    );
  };
  const direction = order.reverse ? "ascending" : "descending";
  if (compact && !scope.length) return null;

  const table = (
    <>
      {!!chosen.length && (
        <div className="sf-actions">
          <strong role="status">{chosen.length} selected</strong>
          <Button
            size="sm"
            variant="outline"
            disabled={!canRequest}
            onClick={() => onAction("changes", chosen)}
          >
            Request changes
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => onAction("task", chosen)}
          >
            Create task
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => onAction("instructions", chosen)}
          >
            Draft instructions
          </Button>
        </div>
      )}
      <Table
        aria-label={compact ? "Findings in this file" : "Security findings"}
        className="sf-table"
      >
        <TableHeader>
          <TableRow>
            {!fixed && (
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
            const open = expanded === f.id;
            const picked = selected.includes(f.id);
            const tagged = notes[f.id] ?? [];
            const state = (
              <span className={"sf-state sf-" + f.change}>{f.change}</span>
            );
            return (
              <Fragment key={f.id}>
                <TableRow data-picked={picked || focusId === f.id || undefined}>
                  {!fixed && (
                    <TableCell className="sf-check">
                      <Checkbox
                        aria-label={"Select " + f.name}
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
                      aria-label={"Details for " + f.name}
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
                      {f.version || f.type} · {f.id}
                    </span>
                    {!compact && (
                      <div className="sf-inline-place">
                        <Location f={f} onFile={openFile} />
                      </div>
                    )}
                  </TableCell>
                  {!compact && (
                    <TableCell className="sf-place">
                      <Location f={f} onFile={openFile} />
                    </TableCell>
                  )}
                  <TableCell className="sf-change">{state}</TableCell>
                  <TableCell className="sf-fix">
                    {compact ? f.fix : remedy(f)}
                  </TableCell>
                </TableRow>
                {open && (
                  <TableRow className="sf-expanded">
                    <TableCell colSpan={6 - Number(compact) - Number(fixed)}>
                      <dl>
                        <div>
                          <dt>
                            {f.type === "Dependency" ? "Advisory" : "Rule"}
                          </dt>
                          <dd>{f.id}</dd>
                        </div>
                        <div>
                          <dt>Location</dt>
                          <dd>
                            {f.repo}
                            {f.path ? "/" + f.path : " · No file location"}
                            {f.line && ":" + f.line}
                          </dd>
                        </div>
                        <div>
                          <dt>Fix</dt>
                          <dd>{remedy(f)}</dd>
                        </div>
                      </dl>
                      {tagged.map((note, i) => (
                        <p key={i}>{note}</p>
                      ))}
                      {!fixed && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => onAction("discuss", [f])}
                        >
                          <MessageSquare aria-hidden="true" /> Discuss
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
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
        <summary>Security findings ({scope.length})</summary>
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
              {c} ({status(c)})
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="sf-stats">
        {filtered ? (
          <>
            <span role="status">
              {rows.length} of {scope.length}{" "}
              {urgent ? "· New urgent findings" : fixed ? "fixed" : "current"}
            </span>
            <Button variant="link" size="sm" onClick={() => update(initial)}>
              Clear filters
            </Button>
          </>
        ) : (
          <span>
            {status("New")} new · {status("Existing")} existing ·{" "}
            {status("Unknown")} unknown
          </span>
        )}
      </div>
      {table}
    </div>
  );
}

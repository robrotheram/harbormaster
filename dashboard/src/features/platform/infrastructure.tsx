import { Fragment, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  Boxes,
  ArrowUpRight,
  Search,
  RefreshCw,
  Cpu,
  MemoryStick,
} from "lucide-react";
import { WorkerLimitSetting } from "@/features/workspaces/worker-limit";
import { usePlatformAdmin } from "@/features/auth/session";
import { snapshotOptions } from "./api";
import {
  BulkWorkerAction,
  WorkerSelection,
  SelectAllWorkers,
  WorkerCheckbox,
  type WorkerBatch,
} from "./worker-actions";
import {
  WorkerPower,
  WorkerPowerErrorRow,
} from "@/features/workspaces/worker-power";
import { openWorkerRow } from "@/features/workspaces/row-navigation";
import { runtimeName } from "@/features/workspaces/worker-runtime-details";
import { workspaceOptions } from "@/features/workspaces/api";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableHeader,
  TableRow,
  TableBody,
  TableHead,
  TableCell,
} from "@/components/ui/table";
import { TooltipButton } from "@/shared/tooltip-button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ErrorNotice, State } from "@/shared/components";
import { bytes, workerActivityState } from "@/shared/format";
import type { Project } from "@/shared/types";

export function Infrastructure({ projects }: { projects: Project[] }) {
  const isAdmin = usePlatformAdmin();
  const snapshot = useQuery(snapshotOptions());
  const queries = useQueries({
    queries: projects.map((p) => workspaceOptions(p.id)),
  });
  const [project, setProject] = useState("");
  const [runtime, setRuntime] = useState("");
  const [search, setSearch] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [batch, setBatch] = useState<WorkerBatch>();
  const workers = [
    ...new Map(
      queries
        .flatMap((q) => (q.isError ? [] : q.data || []))
        .map((w) => [w.id, w]),
    ).values(),
  ];
  const pending = queries.some((q) => q.isPending);
  const failures = projects.filter((_, i) => queries[i].isError);
  const runtimes = [
    ...new Set(workers.map((w) => w.runtime_type || "unknown")),
  ].sort();
  const visible = workers.filter(
    (w) =>
      (!project || w.shared || w.project_id === project) &&
      (!runtime || (w.runtime_type || "unknown") === runtime) &&
      [w.name, w.id, w.agent_kind, w.branch].some((v) =>
        v?.toLowerCase().includes(search.toLowerCase()),
      ),
  );
  function owningProject(worker: (typeof workers)[number]) {
    if (!worker.shared) return worker.project_id;
    return (
      project ||
      projects.find((p) => p.id === worker.project_id)?.id ||
      projects.find((_, i) => queries[i].data?.some((w) => w.id === worker.id))
        ?.id ||
      worker.project_id
    );
  }
  const usage = snapshot.isError ? undefined : snapshot.data?.usage;
  const refresh = () => {
    snapshot.refetch();
    queries.forEach((q) => q.refetch());
  };
  const refreshing = snapshot.isFetching || queries.some((q) => q.isFetching);
  return (
    <>
      {snapshot.data?.scope !== "services" && (
        <div className="infra-resources">
          <span>
            <Boxes size={13} />
            Running <strong>{usage?.running_workspaces ?? "—"}</strong>
          </span>
          <span>
            <Cpu size={13} />
            Allocated CPU{" "}
            <strong>
              {usage?.cpu_allocated == null
                ? "—"
                : `${usage.cpu_allocated} ${usage.cpu_allocated === 1 ? "core" : "cores"}`}
              {usage?.cpu_quota != null && <em> / {usage.cpu_quota} cores</em>}
            </strong>
          </span>
          <span>
            <MemoryStick size={13} />
            Allocated memory{" "}
            <strong>
              {usage?.memory_allocated_bytes == null
                ? "—"
                : bytes(usage.memory_allocated_bytes)}
              {usage?.memory_quota_bytes != null && (
                <em> / {bytes(usage.memory_quota_bytes)}</em>
              )}
            </strong>
          </span>
        </div>
      )}
      {isAdmin && (
        <div className="mb-4">
          <WorkerLimitSetting />
        </div>
      )}
      {snapshot.isError && <ErrorNotice error={snapshot.error} />}
      {failures.length > 0 && (
        <div className="notice error" role="alert">
          {queries.find((q) => q.isError)?.error?.message} <br />
          Worker inventory unavailable for{" "}
          {failures.map((p) => p.name).join(", ")}. Counts exclude these
          projects.{" "}
          <Button
            variant="link"
            className="px-0 text-current underline"
            onClick={refresh}
          >
            Retry
          </Button>
        </div>
      )}
      <section
        className="worker-inventory"
        aria-label="Global worker inventory"
      >
        <div className="queue-heading">
          <p className="text-xs text-muted-foreground">
            {pending ? "…" : workers.length}
            {failures.length ? "+" : ""}{" "}
            {workers.length === 1 && !failures.length && !pending
              ? "worker"
              : "workers"}
            {failures.length || pending ? (
              <>
                {" "}
                · <span>Partial inventory</span>
              </>
            ) : (
              ` across ${projects.length} ${projects.length === 1 ? "project" : "projects"}`
            )}
          </p>
          <TooltipButton
            variant="outline"
            size="icon"
            aria-label="Refresh workers"
            onClick={refresh}
            disabled={refreshing}
          >
            <RefreshCw
              aria-hidden
              className={refreshing ? "loading-refresh" : ""}
            />
          </TooltipButton>
        </div>
        <div className="infra-filters">
          <div className="compact-search">
            <Search size={13} />
            <Input
              className="h-8 pl-8 text-xs md:text-xs shadow-none"
              aria-label="Search workers"
              placeholder="Search workers…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setChecked(new Set());
              }}
            />
          </div>
          <NativeSelect
            size="sm"
            className="text-xs"
            wrapperClassName="infra-filter-select"
            aria-label="Filter workers by project"
            value={project}
            onChange={(e) => {
              setProject(e.target.value);
              setChecked(new Set());
            }}
          >
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            size="sm"
            className="text-xs"
            wrapperClassName="infra-filter-select"
            aria-label="Filter workers by runtime"
            value={runtime}
            onChange={(e) => {
              setRuntime(e.target.value);
              setChecked(new Set());
            }}
          >
            <option value="">All runtimes</option>
            {runtimes.map((r) => (
              <option value={r} key={r}>
                {runtimeName(r)}
              </option>
            ))}
          </NativeSelect>
          {(project || runtime || search) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setProject("");
                setRuntime("");
                setSearch("");
                setChecked(new Set());
              }}
            >
              Clear filters
            </Button>
          )}
        </div>
        <WorkerSelection
          visible={visible}
          checked={checked}
          onChange={setChecked}
          onAction={setBatch}
        />
        <Table
          aria-label="Platform workers"
          containerProps={{ className: "work-table-wrap" }}
          className="work-table infra-table text-[11px]"
        >
          <TableHeader className="[&_th]:h-8 [&_th]:font-normal [&_th]:text-muted-foreground">
            <TableRow>
              <TableHead className="worker-select-cell">
                <SelectAllWorkers
                  visible={visible}
                  checked={checked}
                  onChange={setChecked}
                />
              </TableHead>
              <TableHead className="infra-worker-cell">Worker</TableHead>
              <TableHead>Project</TableHead>
              <TableHead>Runtime</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Activity</TableHead>
              <TableHead>Allocation</TableHead>
              <TableHead>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="[&_td]:whitespace-normal">
            {visible.map((w) => (
              <Fragment key={w.id}>
                <TableRow
                  className="worker-link-row"
                  onClick={openWorkerRow}
                  data-selected={checked.has(w.id)}
                >
                  <TableCell className="worker-select-cell">
                    <WorkerCheckbox
                      label={`Select worker ${w.name || w.id}`}
                      checked={checked.has(w.id)}
                      onChange={() =>
                        setChecked((current) => {
                          const next = new Set(current);
                          if (next.has(w.id)) next.delete(w.id);
                          else next.add(w.id);
                          return next;
                        })
                      }
                    />
                  </TableCell>
                  <TableCell className="infra-worker-cell">
                    <div className="work-name">
                      <div className="min-w-0">
                        <Link
                          data-worker-link=""
                          to="/projects/$projectId/workspaces/$workerId"
                          params={{
                            projectId: owningProject(w),
                            workerId: w.id,
                          }}
                          title={w.name || w.id}
                        >
                          {w.name || w.id}
                        </Link>
                        <span>
                          {w.agent_kind || "Agent"}
                          {w.branch && ` / ${w.branch}`}
                        </span>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="infra-project-cell">
                    <Link
                      to="/projects/$projectId/$section"
                      params={{
                        projectId: owningProject(w),
                        section: "work",
                      }}
                      className="worker-project-link"
                    >
                      {projects.find((p) => p.id === owningProject(w))?.name ||
                        owningProject(w)}
                    </Link>
                  </TableCell>
                  <TableCell className="infra-runtime-cell">
                    <span className="runtime-label">
                      {runtimeName(w.runtime_type)}
                    </span>
                  </TableCell>
                  <TableCell className="infra-status-cell">
                    <State value={workerActivityState(w)} />
                  </TableCell>
                  <TableCell className="infra-activity-cell text-muted-foreground">
                    {w.active_runs < 0 || w.background_jobs < 0
                      ? "Unknown"
                      : `${w.active_runs} runs / ${w.background_jobs} jobs`}
                  </TableCell>
                  <TableCell className="infra-allocation-cell text-muted-foreground">
                    {w.cpu_limit} CPU / {bytes(w.memory_limit_bytes)}
                  </TableCell>
                  <TableCell className="infra-inspect-cell">
                    <WorkerPower
                      compact
                      worker={w}
                      project={owningProject(w)}
                    />
                  </TableCell>
                </TableRow>
                <WorkerPowerErrorRow worker={w} columns={8} />
              </Fragment>
            ))}
          </TableBody>
        </Table>
        {!visible.length && (
          <div className="work-empty">
            <Boxes size={25} />
            <h2 className="text-sm font-medium">
              {pending
                ? "Loading workers…"
                : workers.length
                  ? "No matching workers"
                  : failures.length
                    ? "Worker inventory unavailable"
                    : "No workers provisioned"}
            </h2>
            {!pending && !!workers.length && (
              <p>Try a different project, runtime, or search.</p>
            )}
            {!workers.length && !pending && !failures.length && (
              <Button asChild variant="outline">
                <Link to="/projects">
                  Open projects
                  <ArrowUpRight aria-hidden />
                </Link>
              </Button>
            )}
          </div>
        )}
        <div className="queue-footer">
          <span>
            {visible.length} visible
            {pending
              ? " / loading"
              : failures.length
                ? " / partial inventory"
                : ` / ${workers.length} total`}
          </span>
          <span>Resources show allocated capacity.</span>
        </div>
      </section>
      {batch && (
        <BulkWorkerAction
          batch={batch}
          projects={projects}
          onClose={() => setBatch(undefined)}
          onSucceeded={(id) =>
            setChecked((current) => {
              const next = new Set(current);
              next.delete(id);
              return next;
            })
          }
        />
      )}
    </>
  );
}

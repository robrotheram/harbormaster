import { accessBlocked } from "@/shared/query-policy";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  BulkWorkerAction,
  WorkerSelection,
  SelectAllWorkers,
  type WorkerBatch,
} from "@/features/platform/worker-actions";
import { Tabs } from "radix-ui";
import { WorkerRow } from "./worker-row";
import { WorkspaceForm } from "./workspace-form";
import { projectAgentStatus, workspaceOptions } from "./api";
import {
  Bot,
  BotMessageSquare,
  Server,
  MessageSquarePlus,
  Plus,
  Search,
  RefreshCw,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";

import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Activity, lazy, Suspense, useEffect, useState } from "react";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { keys } from "@/shared/query-keys";

import { useConnectionProfiles } from "@/features/connection-profiles/api";
import { QueryErrorNotice, Observation } from "@/shared/components";
import type { Project } from "@/shared/types";

const HermesSettings = lazy(() =>
  import("@/features/project-assistant/hermes").then(({ HermesSettings }) => ({
    default: HermesSettings,
  })),
);

export function Workspaces({ project }: { project: Project }) {
  const client = useQueryClient();
  const query = useQuery(workspaceOptions(project.id));
  const blocked = accessBlocked(query.error);
  const globalProfiles = useConnectionProfiles(
    !blocked && !!query.data?.length,
  );
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [batch, setBatch] = useState<WorkerBatch>();
  const navigate = useNavigate();
  const routeSearch = useSearch({ from: "/projects/$projectId/$section" });
  const tab = routeSearch.tab === "hermes" ? "hermes" : "workers";
  // Keep drafts after the first visit without polling Hermes on the Workers tab.
  const [visitedHermes, setVisitedHermes] = useState(false);
  useEffect(() => {
    if (tab === "hermes") setVisitedHermes(true);
  }, [tab]);
  const [search, setSearch] = useState(routeSearch.worker || "");
  const [view, setView] = useState<"all" | "running" | "stopped">("all");
  const [create, setCreate] = useState(false);
  const workspaces = blocked ? [] : query.data || [];
  const sharedWorkspace = workspaces.some((workspace) => workspace.shared);
  const agent = workspaces.find((w) => w.project_agent || w.shared);
  const visible = workspaces.filter(
    (w) =>
      (view === "all" ||
        (view === "stopped"
          ? w.state === "STOPPED"
          : ["READY", "BUSY", "STARTING", "STOPPING"].includes(w.state))) &&
      [w.name, w.id, w.branch].some((v) =>
        v?.toLowerCase().includes(search.toLowerCase()),
      ),
  );
  const refresh = () =>
    client.invalidateQueries({ queryKey: keys.project(project.id) });
  const changed = () => {
    setCreate(false);
    refresh();
  };

  const inventory = (
    <>
      {query.isSuccess && (
        <section
          aria-label="Project Agent"
          className="flex flex-wrap items-center gap-4 border-b pb-5"
        >
          <Bot className="size-6 text-primary" />
          <div className="min-w-0 flex-1 basis-48">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold">Project Agent</h2>
              <Badge variant="secondary">{projectAgentStatus(agent)}</Badge>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              {sharedWorkspace
                ? "All projects share this worker, its files, history and connection settings."
                : "Your worker starts on demand and stays warm between tasks until it goes idle. Task files stay in project storage."}
            </p>
          </div>
          {agent && (
            <Button variant="outline" asChild>
              <Link
                to="/projects/$projectId/workspaces/$workerId"
                params={{ projectId: project.id, workerId: agent.id }}
                search={{ panel: "settings" }}
              >
                Worker settings
              </Link>
            </Button>
          )}
          <Button asChild>
            <Link
              to="/projects/$projectId/$section"
              params={{ projectId: project.id, section: "work" }}
              search={{ work: "" }}
            >
              <MessageSquarePlus />
              New thread
            </Link>
          </Button>
        </section>
      )}
      <div className="my-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Execution environments</h2>
        {!sharedWorkspace && (
          <Button disabled={blocked} onClick={() => setCreate(true)}>
            <Plus className="size-4" />
            Create worker
          </Button>
        )}
      </div>
      <QueryErrorNotice query={query} retrying={query.isFetching} />
      {!!workspaces.length && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex min-h-8 max-w-full flex-wrap items-center border bg-background p-0.5">
            {(
              [
                ["all", "All"],
                ["running", "Running"],
                ["stopped", "Stopped"],
              ] as const
            ).map(([value, text]) => (
              <Button
                key={value}
                variant={view === value ? "secondary" : "ghost"}
                size="sm"
                className="h-6 gap-2 px-3 text-xs"
                onClick={() => {
                  setView(value);
                  setChecked(new Set());
                }}
                aria-pressed={view === value}
              >
                {text}
                <span className="text-muted-foreground">
                  {query.data
                    ? workspaces.filter(
                        (w) =>
                          value === "all" ||
                          (value === "stopped"
                            ? w.state === "STOPPED"
                            : [
                                "READY",
                                "BUSY",
                                "STARTING",
                                "STOPPING",
                              ].includes(w.state)),
                      ).length
                    : "—"}
                </span>
              </Button>
            ))}
          </div>
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 max-sm:w-full">
            <div className="compact-search max-sm:w-auto max-sm:min-w-20 max-sm:flex-1">
              <Search size={14} />
              <Input
                aria-label="Search workers"
                placeholder="Find a worker…"
                className="h-8 pl-8 text-xs md:text-xs shadow-none"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setChecked(new Set());
                }}
              />
            </div>
            <Button
              variant="outline"
              size="icon"
              className="size-8"
              aria-label="Refresh workers"
              disabled={query.isFetching}
              onClick={() => refresh()}
            >
              <RefreshCw
                className={cn("size-4", query.isFetching && "loading-refresh")}
              />
            </Button>
          </div>
        </div>
      )}
      {batch && (
        <BulkWorkerAction
          batch={batch}
          projects={[project]}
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
      {blocked ? null : query.isPending ? (
        <div className="loading-placeholder space-y-3 rounded-md border bg-card p-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      ) : !query.data ? null : workspaces.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Create a thread or start a task to use the Project Agent. You can also
          create a separate worker for a custom environment.
        </p>
      ) : (
        <div className="dashboard-panel workspace-inventory overflow-hidden">
          <WorkerSelection
            visible={visible}
            checked={checked}
            onChange={setChecked}
            onAction={setBatch}
          />
          <Table
            aria-label="Workers"
            className="w-full md:min-w-[660px] md:table-fixed"
          >
            <caption className="sr-only">
              Worker state, resources, network access and controls
            </caption>
            <TableHeader className="max-md:hidden">
              <TableRow className="bg-muted/15 hover:bg-muted/15">
                <TableHead className="w-12 pl-3 pr-1">
                  <SelectAllWorkers
                    visible={visible}
                    checked={checked}
                    onChange={setChecked}
                  />
                </TableHead>
                <TableHead>Worker</TableHead>
                <TableHead className="w-[14%]">Status</TableHead>
                <TableHead className="w-[18%]">Allocation</TableHead>
                <TableHead className="w-[20%]">Connections</TableHead>
                <TableHead className="w-[20%] pr-5 text-right">
                  Actions
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="max-md:block">
              {visible.map((workspace) => (
                <WorkerRow
                  key={workspace.id}
                  workspace={workspace}
                  selection={{
                    checked: checked.has(workspace.id),
                    toggle: () =>
                      setChecked((current) => {
                        const next = new Set(current);
                        if (next.has(workspace.id)) next.delete(workspace.id);
                        else next.add(workspace.id);
                        return next;
                      }),
                  }}
                  profiles={globalProfiles.data || []}
                  projectID={project.id}
                />
              ))}
              {!visible.length && (
                <TableRow>
                  <TableCell
                    colSpan={6}
                    className="h-32 text-center text-muted-foreground"
                  >
                    No workers match this filter.{" "}
                    <Button
                      variant="link"
                      size="sm"
                      onClick={() => {
                        setSearch("");
                        setView("all");
                      }}
                    >
                      Clear filters
                    </Button>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/15 px-5 py-2 text-[11px] text-muted-foreground">
            <span>
              {visible.length} of {workspaces.length}{" "}
              {workspaces.length === 1 ? "worker" : "workers"}
            </span>
            <Observation
              at={query.dataUpdatedAt}
              fetching={query.isFetching}
              error={query.isError}
            />
          </div>
        </div>
      )}
      {create && (
        <WorkspaceForm
          project={project}
          onClose={() => setCreate(false)}
          onCreated={changed}
        />
      )}
    </>
  );

  return (
    <>
      <div className="page-title">
        <h1>Agents</h1>
      </div>
      <Tabs.Root
        value={tab}
        onValueChange={(value) =>
          void navigate({
            to: "/projects/$projectId/$section",
            params: { projectId: project.id, section: "workspaces" },
            search: {
              tab: value === "hermes" ? "hermes" : undefined,
              worker: routeSearch.worker,
            },
          })
        }
      >
        <Tabs.List aria-label="Agents" className="settings-tabs">
          <Tabs.Trigger value="workers">
            <Server />
            Workers
          </Tabs.Trigger>
          <Tabs.Trigger value="hermes">
            <BotMessageSquare />
            Hermes
          </Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="workers" className="min-w-0 pt-4">
          {inventory}
        </Tabs.Content>
        <Tabs.Content
          value="hermes"
          className="min-w-0 pt-4 data-[state=inactive]:hidden"
          forceMount={visitedHermes || undefined}
        >
          <Activity mode={tab === "hermes" ? "visible" : "hidden"}>
            <QueryErrorNotice query={query} retrying={query.isFetching} />
            {!blocked && (
              <Suspense fallback={<p role="status">Loading Hermes…</p>}>
                <HermesSettings
                  project={project}
                  workers={query.isSuccess ? query.data : []}
                />
              </Suspense>
            )}
          </Activity>
        </Tabs.Content>
      </Tabs.Root>
    </>
  );
}

import { lazy, Suspense, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { Tabs } from "radix-ui";
import {
  Bot,
  ArrowUpRight,
  Play,
  Settings2,
  Terminal,
  ChevronRight,
  Cpu,
  FolderClosed,
} from "lucide-react";
import { assistantApi, assistantKey, assistantOptions } from "./api";
import { workspaceOptions } from "@/features/workspaces/api";
import { TaskPanel } from "@/features/tasks/task-panel";
import { Button } from "@/components/ui/button";
import { ErrorNotice, State, useRequestKey } from "@/shared/components";
import { keys } from "@/shared/query-keys";
import type { Project, Workspace } from "@/shared/types";

const HermesSettings = lazy(() =>
  import("./hermes").then(({ HermesSettings }) => ({
    default: HermesSettings,
  })),
);

export function ProjectCompanion({ project }: { project: Project }) {
  const { tab } = useSearch({ from: "/projects/$projectId/$section" });
  const navigate = useNavigate();
  return (
    <div className="min-w-0">
      <header className="page-title">
        <h1>Project assistant</h1>
      </header>
      <Tabs.Root
        value={tab === "hermes" ? "hermes" : "overview"}
        onValueChange={(value) =>
          void navigate({
            to: "/projects/$projectId/$section",
            params: { projectId: project.id, section: "assistant" },
            search: { tab: value === "hermes" ? "hermes" : undefined },
          })
        }
      >
        <Tabs.List aria-label="Project assistant" className="settings-tabs">
          <Tabs.Trigger value="overview">Overview</Tabs.Trigger>
          <Tabs.Trigger value="hermes">Hermes setup</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content
          value="overview"
          className="min-w-0 pt-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <AssistantOverview project={project} />
        </Tabs.Content>
        <Tabs.Content
          value="hermes"
          className="min-w-0 pt-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Suspense fallback={<p role="status">Loading Hermes setup…</p>}>
            <HermesSettings project={project} />
          </Suspense>
        </Tabs.Content>
      </Tabs.Root>
    </div>
  );
}

function AssistantOverview({ project }: { project: Project }) {
  const assistant = useQuery(assistantOptions(project.id));
  const workers = useQuery(workspaceOptions(project.id));
  const client = useQueryClient(),
    requestKey = useRequestKey();
  const [task, setTask] = useState<Workspace>();
  const config = assistant.isError ? undefined : assistant.data;
  const hermes = workers.data?.find((w) => w.id === config?.workspace_id);
  const start = useMutation({
    mutationFn: () =>
      assistantApi.start(project.id, requestKey({ project: project.id })),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: assistantKey(project.id) }),
        client.invalidateQueries({ queryKey: keys.workspaces(project.id) }),
      ]);
    },
  });
  const canWork = config?.workspace_ready && hermes?.ready && !workers.isError;
  const canStart =
    config?.saved &&
    config.runtime_available &&
    config.config.mode !== "matrix";
  const workerList =
    workers.data?.filter((w) => w.agent_kind !== "hermes") || [];
  return (
    <>
      <div className="project-companion">
        <section
          className="dashboard-panel companion-primary"
          aria-label="Hermes"
        >
          <div className="companion-heading">
            <span className="hermes-symbol">
              <Bot aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-xl font-semibold tracking-tight">Hermes</h2>
                {config && (
                  <span
                    className="companion-status"
                    data-ready={config.workspace_ready}
                  >
                    {config.workspace_ready
                      ? "Ready"
                      : !config.saved
                        ? "Setup needed"
                        : config.runtime_available
                          ? "Not running"
                          : "Runtime unavailable"}
                  </span>
                )}
              </div>
              <p className="mt-1 text-sm leading-5 text-muted-foreground">
                Plan a change, investigate a problem, or ask about{" "}
                {project.name}.
              </p>
            </div>
          </div>
          {assistant.isError ? (
            <>
              <p className="text-amber-600 dark:text-amber-400" role="status">
                Hermes status unavailable.
              </p>
              <Button variant="outline" onClick={() => assistant.refetch()}>
                Retry status
              </Button>
            </>
          ) : assistant.isPending ? (
            <p className="text-muted-foreground">Checking Hermes…</p>
          ) : (
            config && (
              <>
                <div className="companion-actions">
                  {canWork ? (
                    <Button onClick={() => setTask(hermes)}>
                      <Terminal size={14} />
                      Work with Hermes
                    </Button>
                  ) : canStart ? (
                    <Button
                      disabled={
                        start.isPending ||
                        assistant.isFetching ||
                        workers.isError
                      }
                      onClick={() => start.mutate()}
                    >
                      <Play size={14} />
                      {start.isPending ? "Starting Hermes…" : "Start Hermes"}
                    </Button>
                  ) : (
                    <Link
                      className="factory-action-link text-sm"
                      to="/projects/$projectId/$section"
                      params={{ projectId: project.id, section: "assistant" }}
                      search={{ tab: "hermes" }}
                    >
                      Set up Hermes
                      <ArrowUpRight size={14} />
                    </Link>
                  )}
                  {(canWork || canStart) && (
                    <Button variant="ghost" asChild>
                      <Link
                        to="/projects/$projectId/$section"
                        params={{ projectId: project.id, section: "assistant" }}
                        search={{ tab: "hermes" }}
                      >
                        <Settings2 /> Configure Hermes
                      </Link>
                    </Button>
                  )}
                </div>
                <dl className="companion-facts">
                  <div>
                    <Cpu aria-hidden="true" />
                    <dt>Model</dt>
                    <dd>{config.config.model || "Not configured"}</dd>
                  </div>
                  <div>
                    <FolderClosed aria-hidden="true" />
                    <dt>Context</dt>
                    <dd>{project.name}</dd>
                  </div>
                </dl>
              </>
            )
          )}
          {start.isError && <ErrorNotice error={start.error} />}
        </section>
        <section className="dashboard-panel companion-roster">
          <div className="section-heading px-4 py-3 sm:px-5">
            <h2 className="settings-panel-title flex items-center gap-2">
              Project workers
            </h2>
            <Link
              to="/projects/$projectId/$section"
              params={{ projectId: project.id, section: "workspaces" }}
              className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
              aria-label="Manage project workers"
            >
              Manage workers <ChevronRight size={14} />
            </Link>
          </div>
          {workers.isError ? (
            <p className="text-amber-600 dark:text-amber-400">
              Worker status unavailable.
            </p>
          ) : workers.isPending ? (
            <p className="text-muted-foreground">Loading workers…</p>
          ) : !workerList.length ? (
            <p className="text-muted-foreground">
              Your first work item can create a worker automatically.
            </p>
          ) : (
            <div className="companion-workers">
              {workerList.slice(0, 4).map((w) => (
                <Link
                  key={w.id}
                  to="/projects/$projectId/workspaces/$workerId"
                  params={{ projectId: project.id, workerId: w.id }}
                >
                  <span className="worker-mini-icon">
                    <Terminal size={13} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium" title={w.name || w.id}>
                      {w.name || w.id}
                    </p>
                    <p className="text-xs wrap-anywhere text-muted-foreground">
                      {w.agent_kind || "Agent"} /{" "}
                      {w.runtime_type || "Runtime unknown"}
                    </p>
                  </div>
                  <State value={w.state} />
                  <ChevronRight size={14} className="text-muted-foreground" />
                </Link>
              ))}
            </div>
          )}
          {workerList.length > 4 && (
            <Link
              className="text-sm text-muted-foreground underline"
              to="/projects/$projectId/$section"
              params={{ projectId: project.id, section: "workspaces" }}
            >
              View all {workerList.length} workers
            </Link>
          )}
        </section>
      </div>
      {task && (
        <TaskPanel
          project={project}
          workspace={task}
          onClose={() => setTask(undefined)}
        />
      )}
    </>
  );
}

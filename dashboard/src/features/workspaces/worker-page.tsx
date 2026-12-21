import { taskTemplate } from "./task-templates";
import { lazy, Suspense, useCallback, useState } from "react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Copy, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { TooltipButton } from "@/shared/tooltip-button";
import {
  Empty,
  ErrorNotice,
  QueryErrorNotice,
  Modal,
  State,
} from "@/shared/components";
import { keys } from "@/shared/query-keys";
import { APIError } from "@/shared/http";
import { accessBlocked } from "@/shared/query-policy";
import type { Pairing, Project, Workspace } from "@/shared/types";
import { WorkspaceHistory } from "@/features/history/workspace-history";
import { WorkerAgentActivity } from "./worker-agent-activity";
import { WorkspaceLogs } from "@/features/history/workspace-logs";
import { workspaceOptions, workspacesApi } from "./api";
import { consoleURL, safePairing } from "./connections";
import { bytes, workerActivityState } from "@/shared/format";
import { CopyForm } from "./file-handoff";
import { DeleteWorker } from "./delete-worker";
import { PairingPanel } from "./pairing-panel";
import { WorkspaceSettings } from "./settings";
import { WorkerPower } from "./worker-power";
import { WorkerRuntimeDetails } from "./worker-runtime-details";
import { WorkspaceForm } from "./workspace-form";
import { WorkerSetup } from "./worker-setup";

const WorkerTerminal = lazy(() =>
  import("./worker-terminal").then((module) => ({
    default: module.WorkerTerminal,
  })),
);

const workerRoute = "/projects/$projectId/workspaces/$workerId";
const listRoute = "/projects/$projectId/$section";
type Panel = "environment" | "settings" | "activity";
const panels = [
  [undefined, "Terminal"],
  ["environment", "Environment"],
  ["settings", "Settings"],
  ["activity", "Activity"],
] as const;

export function WorkerPage({
  project,
  workerID,
  panel,
}: {
  project: Project;
  workerID: string;
  panel?: Panel;
}) {
  const query = useQuery(workspaceOptions(project.id));
  const workspaces = accessBlocked(query.error) ? [] : (query.data ?? []);
  const worker = workspaces.find((entry) => entry.id === workerID);
  return (
    <>
      <QueryErrorNotice query={query} retrying={query.isFetching} />
      {worker ? (
        <WorkerDetail
          key={worker.id}
          project={project}
          worker={worker}
          workspaces={workspaces}
          panel={panel}
        />
      ) : query.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading worker…
        </p>
      ) : !query.isError ? (
        <>
          <header className="page-title">
            <h1>Worker unavailable</h1>
          </header>
          <Empty
            title="Choose another worker"
            action={
              <Button asChild>
                <Link
                  to={listRoute}
                  params={{ projectId: project.id, section: "workspaces" }}
                >
                  Open Agents
                </Link>
              </Button>
            }
          >
            This worker may have been removed or moved to another project.
          </Empty>
        </>
      ) : null}
    </>
  );
}

function WorkerDetail({
  project,
  worker,
  workspaces,
  panel,
}: {
  project: Project;
  worker: Workspace;
  workspaces: Workspace[];
  panel?: Panel;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const { tab, checkout } = useSearch({ strict: false });
  const params = { projectId: project.id, workerId: worker.id };
  const [dialog, setDialog] = useState<
    "branch" | "delete" | "copy" | "update"
  >();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [pairing, setPairing] = useState<Pairing>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<unknown>();
  const refresh = useCallback(
    () => client.invalidateQueries({ queryKey: keys.project(project.id) }),
    [client, project.id],
  );
  const openSettings = () => {
    setDialog(undefined);
    void navigate({
      to: workerRoute,
      params,
      search: { panel: "settings", checkout },
    });
  };
  const consoleEnabled = worker.console_enabled || worker.agent_kind === "t3";
  const schedulingBlocked = worker.startup_reason === "WORKSPACE_UNSCHEDULABLE";
  const starting = worker.state === "STARTING" && !schedulingBlocked;
  const transitioning = starting || worker.state === "STOPPING";
  const name = worker.name || worker.id;

  async function operate(
    action: "open" | "pair" | "enable" | "update" | "toggle-updates",
  ) {
    if (busy) return;
    const tab = action === "open" ? window.open("about:blank", "_blank") : null;
    if (tab) tab.opener = null;
    setBusy(true);
    setMessage("");
    setError(undefined);
    try {
      switch (action) {
        case "update":
          setDialog(undefined);
          setMessage("Updating worker…");
          await workspacesApi.update(worker.id);
          setMessage("Worker image is up to date.");
          break;
        case "toggle-updates":
          await workspacesApi.updatePreference(
            worker.id,
            !worker.auto_update_image,
          );
          break;
        case "pair":
          setPairing(
            safePairing(
              await workspacesApi.pair(worker.id),
              worker.id,
              location.origin,
            ),
          );
          break;
        case "enable":
          await workspacesApi.enableConsole(worker.id);
          setMessage("T3 enabled.");
          break;
        case "open": {
          const result = await workspacesApi.start(worker.id);
          if (!result.console_ticket)
            throw new Error(
              "The T3 connection is unavailable. Try opening T3 again.",
            );
          const port = import.meta.env.DEV
            ? import.meta.env.VITE_WORKBENCH_PORT || "8080"
            : location.port;
          const url = consoleURL(
            worker.id,
            result.console_ticket,
            port,
            location.origin,
          );
          if (tab) tab.location.replace(url);
          else setMessage("Allow popups to open T3.");
          break;
        }
      }
    } catch (reason) {
      tab?.close();
      setMessage("");
      if (
        action === "update" &&
        reason instanceof APIError &&
        reason.code === "NOT_READY"
      )
        setMessage("The worker is starting. Its status will refresh here.");
      else setError(reason);
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  return (
    <div className="min-w-0 space-y-4">
      <header className="page-title">
        <div className="flex min-w-0 items-start gap-2 sm:items-center sm:gap-3">
          <TooltipButton
            asChild
            size="icon"
            variant="ghost"
            aria-label="Back to Agents"
          >
            <Link
              to={listRoute}
              params={{ projectId: project.id, section: "workspaces" }}
            >
              <ArrowLeft aria-hidden="true" />
            </Link>
          </TooltipButton>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1>{name}</h1>
              <State
                value={
                  schedulingBlocked ? "BLOCKED" : workerActivityState(worker)
                }
              />
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!worker.shared &&
            worker.worker_image &&
            worker.worker_image.current !== worker.worker_image.target && (
              <Button
                variant="outline"
                disabled={busy || transitioning}
                onClick={() => setDialog("update")}
              >
                Update worker
              </Button>
            )}
          {worker.ready && consoleEnabled && (
            <Button
              variant="outline"
              disabled={busy || transitioning}
              onClick={() => void operate("open")}
            >
              <ExternalLink aria-hidden="true" /> Open T3
            </Button>
          )}
          <WorkerPower
            key={worker.id}
            worker={worker}
            project={project.id}
            disabled={busy}
          />
        </div>
      </header>
      <nav aria-label="Worker sections" className="settings-tabs">
        {panels.map(([value, label]) => (
          <Link
            key={label}
            to={workerRoute}
            params={params}
            search={{ panel: value, checkout }}
            aria-current={panel === value ? "page" : undefined}
            activeOptions={{
              exact: true,
              includeSearch: true,
              explicitUndefined: true,
            }}
          >
            {label}
          </Link>
        ))}
      </nav>
      {schedulingBlocked && (
        <p role="status" className="notice">
          Kubernetes cannot schedule this worker. Stop an idle worker to free
          capacity or contact your platform administrator.
        </p>
      )}
      {error != null && <ErrorNotice error={error} />}
      {message && (
        <p role="status" className="notice">
          {message}
        </p>
      )}
      {!panel &&
        (checkout !== undefined &&
        !/^work_[a-zA-Z0-9_-]{1,123}$/.test(checkout) ? (
          <p role="alert" className="notice">
            This checkout link is invalid. Open the task again from Overview.
          </p>
        ) : worker.ready ? (
          <Suspense fallback={<p role="status">Connecting to terminal…</p>}>
            <WorkerTerminal
              key={checkout}
              workspace={worker}
              checkout={checkout}
              onSessionClosed={refresh}
            />
          </Suspense>
        ) : (
          <section
            aria-label="Worker terminal"
            className="settings-panel text-sm text-muted-foreground"
          >
            {starting ? (
              <p role="status">Waiting for the worker to become ready…</p>
            ) : checkout ? (
              `Start the worker to open task/${checkout}.`
            ) : (
              "Start the worker to connect to its terminal."
            )}
          </section>
        ))}
      {panel === "environment" && (
        <WorkerSetup workspace={worker} onSettings={openSettings} />
      )}
      {panel === "settings" && (
        <div className="min-w-0 space-y-4">
          <WorkspaceSettings
            key={tab}
            initialSection={tab === "subscriptions" ? tab : "worker"}
            workspace={worker}
            onSaved={() => {
              refresh();
              setMessage("Worker settings saved.");
            }}
          />
          <section className="settings-panel" aria-labelledby="worker-controls">
            <h2 id="worker-controls" className="settings-panel-title">
              Worker controls
            </h2>
            <div className="flex items-center gap-2">
              <code className="break-all text-xs text-muted-foreground">
                {worker.id}
              </code>
              <TooltipButton
                size="icon"
                variant="ghost"
                aria-label="Copy worker ID"
                onClick={async () => {
                  setMessage("");
                  setError(undefined);
                  try {
                    await navigator.clipboard.writeText(worker.id);
                    setMessage("Worker ID copied.");
                  } catch {
                    setError(
                      new Error("Select the worker ID to copy it manually."),
                    );
                  }
                }}
              >
                <Copy aria-hidden />
              </TooltipButton>
            </div>
            <div className="flex flex-wrap gap-2">
              {worker.ready && consoleEnabled && (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => void operate("pair")}
                >
                  Connect T3 desktop
                </Button>
              )}
              {worker.ready &&
                !consoleEnabled &&
                worker.agent_kind === "codex" &&
                !taskTemplate(worker.template_id) && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => void operate("enable")}
                  >
                    Enable T3
                  </Button>
                )}
              {!worker.shared && (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => setDialog("branch")}
                >
                  Branch worker
                </Button>
              )}
              {workspaces.length > 1 && (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => setDialog("copy")}
                >
                  Copy a file
                </Button>
              )}
            </div>
          </section>
          <WorkerRuntimeDetails worker={worker} project={project} />
          {!worker.shared && worker.worker_image && (
            <label className="settings-panel flex items-center gap-3">
              <Checkbox
                checked={!!worker.auto_update_image}
                disabled={busy}
                onCheckedChange={() => void operate("toggle-updates")}
              />
              Update this worker’s image automatically when it starts
            </label>
          )}
          {!worker.shared && (
            <section className="settings-panel" aria-labelledby="remove-worker">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 id="remove-worker" className="sr-only">
                    Remove worker
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Private disks are retained.
                  </p>
                </div>
                <Button
                  variant="outline"
                  className="text-destructive"
                  disabled={busy}
                  onClick={() => setDialog("delete")}
                >
                  Delete worker
                </Button>
              </div>
            </section>
          )}
        </div>
      )}
      {panel === "activity" && (
        <section
          aria-label={historyOpen ? "Message history" : "Activity logs"}
          className="min-w-0 space-y-4"
        >
          <WorkerAgentActivity
            projectID={project.id}
            worker={worker}
            watchingHistory={historyOpen}
          />
          <div
            className="settings-tabs"
            aria-label="Activity views"
            role="group"
          >
            <Button
              variant="ghost"
              className="rounded-none border-0 border-b-2 aria-pressed:border-primary"
              type="button"
              aria-pressed={!historyOpen}
              onClick={() => setHistoryOpen(false)}
            >
              Activity logs
            </Button>
            <Button
              variant="ghost"
              className="rounded-none border-0 border-b-2 aria-pressed:border-primary"
              type="button"
              aria-pressed={historyOpen}
              onClick={() => setHistoryOpen(true)}
            >
              Message history
            </Button>
          </div>
          {historyOpen ? (
            <WorkspaceHistory
              project={project}
              workspace={worker}
              workspaces={[worker]}
            />
          ) : (
            <WorkspaceLogs
              project={project}
              workspace={worker}
              workspaces={[worker]}
            />
          )}
        </section>
      )}
      {dialog === "update" && worker.worker_image && (
        <Modal title="Update worker" onClose={() => setDialog(undefined)}>
          <p>
            {worker.ready
              ? "This worker will stop and restart on the new image. Finish active work and close its terminals first."
              : "This worker will start on the new image."}{" "}
            Files in its retained volume stay with the worker.
          </p>
          <dl className="space-y-2 text-sm">
            <dt>Current image</dt>
            <dd className="break-all font-mono text-xs">
              {worker.worker_image.current}
            </dd>
            <dt>Available image</dt>
            <dd className="break-all font-mono text-xs">
              {worker.worker_image.target}
            </dd>
          </dl>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDialog(undefined)}>
              Cancel
            </Button>
            <Button
              disabled={busy || !["READY", "STOPPED"].includes(worker.state)}
              onClick={() => void operate("update")}
            >
              {worker.ready ? "Update and restart" : "Update and start"}
            </Button>
          </div>
        </Modal>
      )}
      {dialog === "copy" && (
        <CopyForm
          project={project}
          workspaces={workspaces}
          initialSource={worker.id}
          onClose={() => setDialog(undefined)}
          onCopied={(size) => {
            setDialog(undefined);
            setMessage("File copied (" + bytes(size) + ").");
            refresh();
          }}
        />
      )}
      {dialog === "branch" && (
        <WorkspaceForm
          project={project}
          parent={worker}
          onClose={() => setDialog(undefined)}
          onCreated={() => {
            refresh();
            setDialog(undefined);
            setMessage("Worker branched.");
          }}
        />
      )}
      {dialog === "delete" && (
        <DeleteWorker
          workspace={worker}
          onClose={() => setDialog(undefined)}
          onDeleted={() => {
            setDialog(undefined);
            refresh();
            void navigate({
              to: listRoute,
              params: { projectId: project.id, section: "workspaces" },
              replace: true,
            });
          }}
        />
      )}
      {pairing && (
        <PairingPanel
          workspace={worker}
          value={pairing}
          onClose={() => setPairing(undefined)}
        />
      )}
    </div>
  );
}

import { logsOptions, type Logs } from "./logs-api";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Pause, Play, RefreshCw } from "lucide-react";

import { Modal, QueryErrorNotice, Observation } from "@/shared/components";
import { label, workerActivityState } from "@/shared/format";
import { TooltipButton } from "@/shared/tooltip-button";
import { NativeSelect } from "@/components/ui/native-select";
import type { Project, Workspace } from "@/shared/types";

function sourceLabel(source: string) {
  return source === "workspace"
    ? "Worker"
    : source === "t3"
      ? "T3"
      : label(source);
}

export function eventText(
  e: Pick<Logs["items"][number], "kind" | "tool" | "status">,
) {
  const text: Record<string, string> = {
    "task.queued": "Task queued",
    "task.started": "Task started",
    "task.succeeded": "Task succeeded",
    "task.failed": "Task failed",
    "task.cancelled": "Task cancelled",
    "agent.started": "Agent started",
    "agent.completed": "Agent completed",
    "agent.failed": "Agent failed",
    "tool.started": "Tool started",
    "tool.completed": "Tool completed",
    "service.started": "Listener started",
    "service.connected": "Listener connected",
    "service.stopped": "Listener stopped",
    "service.failed": "Listener failed",
    "message.received": "Message received",
    "response.started": "Preparing response",
    "response.completed": "Response prepared",
    "response.failed": "Response failed",
    "workspace.state": "Worker state",
    "workspace.review_released": "Released capacity for project work",
    "workspace.oom_kill":
      "The worker ran out of memory and Linux killed a process",
    "agent.state": "Agent state",
  };
  return (
    (text[e.kind] || "Activity") +
    (e.tool ? ` · ${e.tool}` : "") +
    (e.status ? ` · ${label(e.status)}` : "")
  );
}
export function WorkspaceLogs({
  project,
  workspace,
  workspaces,
  onClose,
}: {
  project: Project;
  workspace?: Workspace;
  workspaces: Workspace[];
  onClose?: () => void;
}) {
  const [selected, setSelected] = useState(workspace?.id || "");
  const [live, setLive] = useState(true);
  const [source, setSource] = useState("");
  const query = useQuery({
    ...logsOptions(project.id, selected),
    refetchInterval: live ? 2000 : false,
    refetchOnWindowFocus: live,
    refetchOnReconnect: live,
  });
  const items = (query.data?.items || []).filter(
    (e) => !source || e.source === source,
  );
  const names = new Map(workspaces.map((w) => [w.id, w.name || w.id]));
  const content = (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap gap-3 items-center">
        {onClose && (
          <NativeSelect
            aria-label="Worker log filter"
            wrapperClassName="w-full sm:w-auto sm:flex-1"
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
          >
            <option value="">All workers in this project</option>
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name || w.id}
              </option>
            ))}
          </NativeSelect>
        )}
        <NativeSelect
          aria-label="Log source"
          wrapperClassName="w-full sm:w-auto min-w-0"
          value={source}
          onChange={(e) => setSource(e.target.value)}
        >
          <option value="">All sources</option>
          {["workspace", "codex", "claude", "t3"].map((s) => (
            <option key={s} value={s}>
              {sourceLabel(s)}
            </option>
          ))}
        </NativeSelect>
        <TooltipButton
          variant="outline"
          size="icon"
          aria-label={live ? "Pause updates" : "Resume updates"}
          onClick={() => setLive((v) => !v)}
        >
          {live ? <Pause aria-hidden /> : <Play aria-hidden />}
        </TooltipButton>
        <TooltipButton
          variant="outline"
          size="icon"
          aria-label="Refresh"
          tooltip="Refresh activity logs"
          disabled={query.isFetching}
          onClick={() => query.refetch()}
        >
          <RefreshCw
            aria-hidden
            className={query.isFetching ? "loading-refresh" : ""}
          />
        </TooltipButton>
      </div>
      <p className="text-xs text-muted-foreground">
        {live ? "Live updates every 2 seconds." : "Updates paused."} Showing up
        to 500 recorded events.
      </p>
      <Observation
        at={query.dataUpdatedAt}
        fetching={query.isFetching}
        error={query.isError}
      />
      {selected &&
        query.data &&
        !query.isError &&
        (onClose || !!query.data.services?.length) && (
          <div className="rounded-lg border p-3 text-sm space-y-1">
            {onClose && (
              <p>
                {label(workerActivityState(query.data))} ·{" "}
                {query.data.active_runs ?? "—"}{" "}
                {query.data.active_runs === 1 ? "run" : "runs"} ·{" "}
                {query.data.background_jobs ?? "—"} background{" "}
                {query.data.background_jobs === 1 ? "process" : "processes"}
              </p>
            )}
            {query.data.services?.map((s) => (
              <p key={s.name}>
                {s.name}: <strong>{s.state}</strong>
              </p>
            ))}
          </div>
        )}
      <QueryErrorNotice query={query} retrying={query.isFetching} />
      <div
        className="dashboard-panel max-h-[60dvh] overflow-auto focus-visible:outline-2 focus-visible:outline-ring"
        role="log"
        aria-label="Worker activity events"
        aria-live="off"
        tabIndex={0}
      >
        {query.isPending ? (
          <p role="status" className="p-4">
            Loading activity…
          </p>
        ) : items.length === 0 && !query.isError ? (
          <p className="p-4 text-sm text-muted-foreground">
            {source
              ? "No recorded events match this source. Choose All sources to see other activity."
              : "No activity recorded yet. Viewing logs does not start a worker."}
          </p>
        ) : items.length ? (
          <table className="block w-full text-left text-sm sm:table">
            <thead className="sr-only sm:not-sr-only sm:sticky sm:top-0 bg-background">
              <tr>
                <th className="p-3">Time</th>
                <th className="p-3">
                  {onClose ? "Worker / source" : "Source"}
                </th>
                <th className="p-3">Activity</th>
              </tr>
            </thead>
            <tbody className="block sm:table-row-group">
              {items.map((e) => (
                <tr
                  key={e.workspace_id + e.id}
                  className="grid grid-cols-2 border-t sm:table-row"
                >
                  <td
                    className="block p-3 whitespace-nowrap font-mono text-xs sm:table-cell"
                    title={e.at}
                  >
                    {new Date(e.at).toLocaleTimeString()}
                  </td>
                  <td className="block min-w-0 p-3 sm:table-cell">
                    {onClose && (
                      <span>{names.get(e.workspace_id) || e.workspace_id}</span>
                    )}
                    <span className="block text-xs text-muted-foreground">
                      {sourceLabel(e.source)}
                    </span>
                  </td>
                  <td className="block min-w-0 col-span-2 px-3 pb-3 sm:table-cell sm:p-3">
                    {eventText(e)}
                    {e.task_id && (
                      <span className="block break-all font-mono text-xs text-muted-foreground">
                        {e.task_id}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>
    </div>
  );
  return onClose ? (
    <Modal title="Worker activity logs" onClose={onClose} wide>
      {content}
    </Modal>
  ) : (
    content
  );
}

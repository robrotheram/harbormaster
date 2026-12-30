import { taskTemplate } from "./task-templates";
import { WorkerCheckbox } from "@/features/platform/worker-actions";
import { GitBranch, Globe, Network } from "lucide-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { WorkerPower, WorkerPowerErrorRow } from "./worker-power";
import { openWorkerRow } from "./row-navigation";
import { TableCell, TableRow } from "@/components/ui/table";
import {
  isGitHubOnly,
  profileIDs,
  profileUpdatePending,
} from "@/features/connection-profiles/policy";
import { WorkspaceActivity } from "@/features/history/workspace-activity";
import { bytes } from "@/shared/format";
import type { Workspace, GlobalConnectionProfile } from "@/shared/types";

export function WorkerRow({
  workspace,
  projectID,
  selection,
  profiles,
}: {
  workspace: Workspace;
  projectID: string;
  selection: { checked: boolean; toggle: () => void };
  profiles: GlobalConnectionProfile[];
}) {
  const navigate = useNavigate();
  const console = workspace.console_enabled || workspace.agent_kind === "t3";
  const task = taskTemplate(workspace.template_id);
  const ids = profileIDs(workspace);
  const linked = profiles.filter((p) => ids.includes(p.id));
  const pending = linked.some((p) => profileUpdatePending(workspace, p));
  const profileNames =
    linked.length === ids.length ? linked.map((p) => p.name).join(", ") : "";
  const open = workspace.connections?.mode === "open";
  return (
    <>
      <TableRow
        data-workspace={workspace.id}
        data-selected={selection.checked}
        onClick={openWorkerRow}
        className="worker-link-row project-worker-row"
      >
        <TableCell className="worker-select-cell pl-3 pr-1">
          <WorkerCheckbox
            label={"Select worker " + (workspace.name || workspace.id)}
            checked={selection.checked}
            onChange={selection.toggle}
          />
        </TableCell>
        <TableCell className="worker-identity-cell py-3">
          <div className="min-w-0">
            <Link
              to="/projects/$projectId/workspaces/$workerId"
              params={{ projectId: projectID, workerId: workspace.id }}
              data-worker-link=""
              aria-label={`Open worker ${workspace.name || workspace.id}`}
              className="block w-fit max-w-full truncate text-sm font-medium hover:underline"
              title={`${workspace.name || "Untitled worker"} (${workspace.id})`}
            >
              {workspace.name || "Untitled worker"}
            </Link>
            {!workspace.shared &&
              workspace.worker_image &&
              workspace.worker_image.current !==
                workspace.worker_image.target && (
                <Link
                  to="/projects/$projectId/workspaces/$workerId"
                  params={{ projectId: projectID, workerId: workspace.id }}
                  className="text-xs underline"
                >
                  Update available
                </Link>
              )}
            <div className="mt-1.5 flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground max-sm:mt-0">
              <span className="shrink-0">
                {workspace.agent_kind &&
                !["codex", "t3"].includes(workspace.agent_kind)
                  ? "Unsupported agent"
                  : task
                    ? task.name + " (lightweight)"
                    : console
                      ? "T3 / Codex"
                      : "Codex"}
              </span>
              {!workspace.name && (
                <span className="truncate" title={workspace.id}>
                  {workspace.id}
                </span>
              )}
              {workspace.branch && (
                <span
                  className="flex min-w-0 items-center gap-1"
                  title={workspace.branch}
                >
                  <GitBranch className="size-3 shrink-0" />
                  <span className="truncate">{workspace.branch}</span>
                </span>
              )}
            </div>
          </div>
        </TableCell>
        <TableCell className="worker-state-cell">
          <WorkspaceActivity
            workspace={workspace}
            onOpenActivity={() =>
              void navigate({
                to: "/projects/$projectId/workspaces/$workerId",
                params: { projectId: projectID, workerId: workspace.id },
                search: { panel: "activity" },
              })
            }
          />
        </TableCell>
        <TableCell className="worker-allocation-cell">
          <div className="text-xs">
            {workspace.cpu_limit} CPU{" "}
            <span className="mx-1 text-muted-foreground">/</span>{" "}
            {bytes(workspace.memory_limit_bytes)}
          </div>
          <div className="mt-1.5 text-[11px] text-muted-foreground max-sm:mt-0">
            {workspace.runtime_type === "firecracker"
              ? "Firecracker"
              : workspace.runtime_type || "Runtime unreported"}
            {workspace.ready && workspace.memory_bytes != null && (
              <span> · {bytes(workspace.memory_bytes)} used</span>
            )}
          </div>
        </TableCell>
        <TableCell className="worker-connections-cell">
          <div className="flex items-center gap-1.5 text-xs font-medium max-sm:items-start">
            {open ? (
              <Globe className="size-3.5 text-amber-600 max-sm:mt-px max-sm:shrink-0" />
            ) : (
              <Network className="size-3.5 text-muted-foreground max-sm:mt-px max-sm:shrink-0" />
            )}
            <span
              className="max-w-44 truncate max-sm:max-w-none max-sm:wrap-anywhere max-sm:whitespace-normal"
              title={
                profileNames
                  ? profileNames + " · " + connectionLabel(workspace)
                  : connectionLabel(workspace)
              }
            >
              {profileNames || connectionLabel(workspace)}
            </span>
          </div>
          <div className="mt-1.5 text-[11px] text-muted-foreground max-sm:mt-0.5 max-sm:ps-5">
            {ids.length > 1
              ? `${ids.length} global profiles`
              : workspace.connection_profile_id
                ? `Global profile · v${workspace.connection_profile_revision}`
                : "Worker-specific"}
          </div>
          {pending && (
            <div className="mt-1.5 text-[11px] text-amber-700 max-sm:mt-0.5 max-sm:ps-5 dark:text-amber-400">
              Profile update pending
            </div>
          )}
        </TableCell>
        <TableCell className="worker-power-cell pr-5">
          <div className="flex flex-wrap items-center justify-end gap-1.5 max-sm:[&>button]:min-h-9">
            <WorkerPower worker={workspace} project={projectID} compact />
          </div>
        </TableCell>
      </TableRow>
      <WorkerPowerErrorRow worker={workspace} columns={6} />
    </>
  );
}

function connectionLabel(workspace: Workspace) {
  const p = workspace.connections;
  if (p?.mode === "open") return "Fully open · unrestricted network";
  if (isGitHubOnly(p)) return "GitHub allowed";
  if (p?.mode === "allowlist")
    return "Allowlist · " + p.destinations.length + " destinations";
  return "External connections blocked";
}

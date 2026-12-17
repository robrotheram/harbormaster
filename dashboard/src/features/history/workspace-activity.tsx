import { State } from "@/shared/components";

import type { Workspace } from "@/shared/types";

export function WorkspaceActivity({
  workspace,
  onOpenActivity,
}: {
  workspace: Workspace;
  onOpenActivity: () => void;
}) {
  const hasJobs = workspace.ready && workspace.background_jobs > 0;
  const schedulingBlocked =
    workspace.startup_reason === "WORKSPACE_UNSCHEDULABLE";
  const count = schedulingBlocked
    ? "Awaiting cluster capacity"
    : workspace.state === "STOPPED"
      ? "Files retained"
      : workspace.active_runs || workspace.background_jobs
        ? `${workspace.active_runs} ${workspace.active_runs === 1 ? "run" : "runs"} / ${workspace.background_jobs} ${workspace.background_jobs === 1 ? "job" : "jobs"}`
        : workspace.state === "READY"
          ? null
          : "Checking activity";
  return (
    <>
      <State value={schedulingBlocked ? "BLOCKED" : workspace.state} />
      {count && (
        <div className="mt-2 text-xs text-muted-foreground">{count}</div>
      )}
      {hasJobs && (
        <button
          type="button"
          onClick={onOpenActivity}
          aria-label={`View background job activity for ${workspace.name || "workspace"}: ${workspace.background_jobs} background processes`}
          className="mt-1.5 block text-left text-xs text-muted-foreground underline decoration-dotted underline-offset-4 hover:text-foreground focus-visible:rounded focus-visible:outline-2 focus-visible:outline-ring max-md:ml-auto max-md:text-right"
        >
          {workspace.background_jobs} background{" "}
          {workspace.background_jobs === 1 ? "process" : "processes"} — view
          activity
        </button>
      )}
    </>
  );
}

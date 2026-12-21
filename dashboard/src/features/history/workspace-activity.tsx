import { State } from "@/shared/components";
import { Button } from "@/components/ui/button";

import { workerActivityState } from "@/shared/format";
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
      <State
        value={schedulingBlocked ? "BLOCKED" : workerActivityState(workspace)}
      />
      {count && (
        <div className="mt-2 text-xs text-muted-foreground">{count}</div>
      )}
      {hasJobs && (
        <Button
          type="button"
          variant="link"
          onClick={onOpenActivity}
          aria-label={`View background job activity for ${workspace.name || "workspace"}: ${workspace.background_jobs} background processes`}
          className="mt-1.5 block h-auto px-0 text-left text-xs whitespace-normal text-muted-foreground underline decoration-dotted hover:text-foreground max-md:ml-auto max-md:text-right"
        >
          {workspace.background_jobs} background{" "}
          {workspace.background_jobs === 1 ? "process" : "processes"} — view
          activity
        </Button>
      )}
    </>
  );
}

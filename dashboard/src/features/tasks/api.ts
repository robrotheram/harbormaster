import { request } from "@/shared/http";
import { privateContentOptions } from "@/shared/private-content";

export const resultOptions = (
  project: string,
  workspace: string,
  task: string | undefined,
  enabled: boolean,
  noStart = false,
  attempt?: { project_saved?: boolean; work_item_id: string; id: string },
) => ({
  ...privateContentOptions,
  queryKey: [
    "project",
    project,
    "task",
    workspace,
    task,
    "result",
    noStart,
    attempt?.project_saved ? attempt.id : null,
  ],
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    request<{ content: string; next_offset: number }>(
      attempt?.project_saved
        ? `/work-items/${encodeURIComponent(attempt.work_item_id)}/attempts/${encodeURIComponent(attempt.id)}/result?project_id=${encodeURIComponent(project)}`
        : `/workspaces/${encodeURIComponent(workspace)}/tasks/${encodeURIComponent(task ?? "")}/result?limit=65536` +
            (noStart ? "&no_start=1" : ""),
      undefined,
      signal,
    ),
  enabled: enabled && !!(attempt?.project_saved || task),
});

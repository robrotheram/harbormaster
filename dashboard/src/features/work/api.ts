import { request, requireProject, APIError } from "@/shared/http";
import { workStage } from "./stages";

export type Artifact = {
  id?: string;
  source_path?: string;
  size_bytes?: number;
  sha256?: string;
  name?: string;
  kind?: string;
  content_url?: string;
};
export type AgentModel = {
  provider: string;
  model: string;
  reasoning_effort?: string;
};
export type WorktreeApproval = {
  repositories?: {
    name: string;
    expected_head?: string;
    integrated_head?: string;
  }[];
  attempt: string;
  version: string;
  reviewer: string;
  at: string;
  note?: string;
  integrated_at?: string;
  integrated_by?: string;
};
export type WorkItem = Partial<AgentModel> & {
  chat_access?: "owner" | "outputs" | "audit";
  provider_integration?: {
    attempt: string;
    feature_id: string;
    at: string;
    actor: string;
  };
  approval?: WorktreeApproval;
  automatic_worker?: boolean;
  file_space?: "worker" | "worktree";
  can_browse_files?: boolean;
  archived?: boolean;
  workspace_profile?: "software" | "desktop" | "data-science";
  controller_id?: string;
  reviewer_id?: string;
  control_history?: { from: string; to: string; actor: string; at: string }[];
  id: string;
  project_id: string;
  workspace_id: string;
  specification_path: string;
  specification_digest: string;
  kind: "software" | "desktop" | "research" | "digest" | "data-science";
  state: string;
  artifact_paths?: string[];
  latest_attempt_id?: string;
  error_code?: string;
  created_at: string;
  updated_at: string;
};
export type Attempt = {
  chat_access?: "owner" | "outputs" | "audit";
  approvals?: WorktreeApproval[];
  project_saved?: boolean;
  reviewed_by?: string;
  id: string;
  work_item_id: string;
  workspace_id: string;
  task_id?: string;
  parent_attempt_id?: string;
  review_state?: string;
  review_feedback?: string;
  specification_path?: string;
  state: string;
  error_code?: string;
  artifacts?: Artifact[];
  created_at: string;
  updated_at: string;
};
export type TaskChanges = {
  files: { path: string; status: string; source?: string }[];
  diff?: string;
  truncated?: boolean;
};
type WorkCreate = Partial<AgentModel> & {
  project_id: string;
  workspace_id?: string;
  instruction?: string;
  empty_thread?: true;
  specification_path?: string;
  specification_digest?: string;
  kind: WorkItem["kind"];
  artifact_paths?: string[];
};
const path = (id: string) => "/work-items/" + encodeURIComponent(id);
const scope = (project: string) => "?project_id=" + encodeURIComponent(project);
export const workKeys = {
  list: (project: string) => ["project", project, "work"] as const,
  detail: (project: string, id: string) =>
    ["project", project, "work", id] as const,
  attempts: (project: string, id: string) =>
    ["project", project, "work", id, "attempts"] as const,
};
// Work and board pages share the immutable work ID cursor.
export async function workPages<T extends { id: string; project_id: string }>(
  endpoint: "/work-items" | "/board",
  project: string,
  signal?: AbortSignal,
) {
  const result: T[] = [];
  let after = "";
  do {
    const page = await request<{ items: T[]; next?: string }>(
      endpoint +
        scope(project) +
        (after ? "&after=" + encodeURIComponent(after) : ""),
      undefined,
      signal,
    );
    result.push(...requireProject(page.items ?? [], project));
    if (
      page.next &&
      (page.next <= after || page.next !== page.items.at(-1)?.id)
    )
      throw new APIError("INVALID_RESPONSE", 502);
    after = page.next || "";
  } while (after);
  return result;
}

export const workApi = {
  saveReport: (
    project: string,
    id: string,
    worker: string,
    report: { path: string; markdown: string; previous?: string },
  ) =>
    request<{ path: string }>(path(id) + "/reports", {
      project_id: project,
      worker_id: worker,
      ...report,
    }),
  files: async (project: string, id: string, signal: AbortSignal) => {
    const listing = await request<{ paths: string[]; truncated?: boolean }>(
      path(id) + "/files" + scope(project),
      undefined,
      signal,
    );
    if (
      !Array.isArray(listing?.paths) ||
      listing.paths.some((path) => typeof path !== "string")
    )
      throw new APIError("WORKSPACE_FILES_UNAVAILABLE", 503);
    return listing;
  },
  file: (project: string, id: string, file: string, signal: AbortSignal) =>
    request<{ path: string; content?: string }>(
      path(id) + "/files" + scope(project),
      { path: file },
      signal,
    ),
  changes: (
    project: string,
    id: string,
    attempt: string,
    signal: AbortSignal,
  ) =>
    request<TaskChanges | null>(
      path(id) +
        "/attempts/" +
        encodeURIComponent(attempt) +
        "/changes" +
        scope(project),
      undefined,
      signal,
    ),
  instruction: async (
    project: string,
    id: string,
    signal?: AbortSignal,
    revision?: "first",
  ) => {
    const value = await request<{
      project_id: string;
      work_item_id: string;
      instruction: string;
    }>(
      path(id) +
        "/instruction" +
        scope(project) +
        (revision ? "&revision=" + revision : ""),
      undefined,
      signal,
    );
    requireProject([value], project);
    if (value.work_item_id !== id)
      throw new APIError("NOT_FOUND_OR_FORBIDDEN", 403);
    return value.instruction;
  },
  begin: async (payload: WorkCreate, key: string) => {
    const item = await workApi.create(payload, key);
    try {
      await workApi.run(payload.project_id, item.id, key);
      return { item, error: undefined as unknown };
    } catch (error) {
      // Keep the saved draft reachable if dispatch could not be requested.
      return { item, error };
    }
  },
  continue: (
    project: string,
    id: string,
    instruction: string,
    expected_attempt_id: string,
    idempotency_key: string,
    selection?: AgentModel,
    screenshots?: { content: string; note: string }[],
    workspace?: string,
    expected_version?: string,
  ) =>
    request<Attempt>(path(id) + "/continue", {
      project_id: project,
      instruction,
      presentation: "interactive-v1",
      ...(selection ? { selection } : {}),
      ...(screenshots?.length ? { screenshots } : {}),
      ...(workspace ? { workspace_id: workspace } : {}),
      expected_attempt_id,
      expected_version,
      idempotency_key,
    }),
  list: (project: string, signal?: AbortSignal) =>
    workPages<WorkItem>("/work-items", project, signal),
  detail: async (project: string, id: string, signal?: AbortSignal) => {
    const item = await request<WorkItem>(
      path(id) + scope(project),
      undefined,
      signal,
    );
    requireProject([item], project);
    if (item.id !== id) throw new APIError("NOT_FOUND_OR_FORBIDDEN", 403);
    return item;
  },
  attempts: async (project: string, id: string, signal?: AbortSignal) => {
    const value = await request<{ items: Attempt[] }>(
      path(id) + "/attempts" + scope(project),
      undefined,
      signal,
    );
    if (value.items.some((a) => a.work_item_id !== id))
      throw new APIError("NOT_FOUND_OR_FORBIDDEN", 403);
    return value.items;
  },
  create: (payload: WorkCreate, idempotency_key: string) =>
    request<WorkItem>("/work-items", {
      ...payload,
      presentation: "interactive-v1",
      idempotency_key,
    }),
  run: (
    project: string,
    id: string,
    idempotency_key: string,
    selection?: AgentModel,
  ) =>
    request(path(id) + "/run", {
      project_id: project,
      idempotency_key,
      selection,
    }),
  setProfile: (
    item: WorkItem,
    profile: NonNullable<WorkItem["workspace_profile"]>,
  ) =>
    request<WorkItem>(path(item.id) + "/profile", {
      project_id: item.project_id,
      profile,
      expected_profile: item.workspace_profile ?? item.kind,
      expected_attempt_id: item.latest_attempt_id ?? "",
    }),
  setArchived: (project: string, id: string, archived: boolean) =>
    request<WorkItem>(path(id) + "/archive", { project_id: project, archived }),
  cancel: (project: string, id: string) =>
    request(path(id) + "/cancel", { project_id: project }),
  review: (
    project: string,
    id: string,
    accepted: boolean,
    expected_attempt_id?: string,
    feedback?: string,
    expected_version?: string,
  ) =>
    request(path(id) + "/review", {
      project_id: project,
      accepted,
      expected_attempt_id,
      feedback,
      expected_version,
    }),
};
export const workOptions = (project: string) => ({
  queryKey: workKeys.list(project),
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    workApi.list(project, signal),
  refetchInterval: 5000,
});
// Only backend-returned HTTP content links or existing same-origin API paths.
export function evidenceURL(value?: string) {
  if (!value || value.trim() !== value) return undefined;
  if (/^\/(?:v1|ui-api|dashboard-api)\//.test(value) && !value.includes("\\"))
    return value.startsWith("/v1/") ? "/ui-api/" + value.slice(4) : value;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}
export function workActions(state: string) {
  const s = state.toLowerCase();
  return {
    run: [
      "draft",
      "planned",
      "in_progress",
      "changes_requested",
      "failed",
      "cancelled",
      "rejected",
    ].includes(s),
    cancel: ["queued", "running", "blocked", "pending"].includes(s),
    review: workStage(s) === "review",
  };
}

export function canContinueWork(item: WorkItem) {
  return (
    !!item.latest_attempt_id &&
    [
      "planned",
      "in_progress",
      "changes_requested",
      "completed",
      "accepted",
      "awaiting_review",
      "failed",
      "cancelled",
    ].includes(item.state)
  );
}

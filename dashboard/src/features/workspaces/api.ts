import {
  retryTransient,
  pollUnlessBlocked,
  refocusUnlessBlocked,
} from "@/shared/query-policy";
import { request, requireProject } from "@/shared/http";
import { label, workerActivityState } from "@/shared/format";
import { keys } from "@/shared/query-keys";
import type { Workspace, StartResult, Pairing } from "@/shared/types";
export type WorkspaceCreate = {
  project_id: string;
  name: string;
  agent_kind: string;
  template_id?: string;
  connection_profile_id?: string;
  connection_profile_ids?: string[];
  parent_id?: string;
  branch?: string;
};
export type WorkspaceSettings = {
  idle_timeout_minutes: number;
  connection_profile_id?: string;
  connection_profile_ids?: string[];
  connections?: import("@/shared/types").ConnectionPolicy;
};
export interface StartReadiness {
  workspace_id: string;
  project_id: string;
  checked_at: string;
  can_start: boolean;
  checks: {
    id: string;
    label: string;
    status: "passed" | "blocked" | "unknown" | "warning";
    code?: string;
    message: string;
  }[];
}
export const workspacesApi = {
  templates: async (project: string, signal: AbortSignal) => {
    const response = await request<{ task_templates?: string[] | null }>(
      "/workspaces?templates=1&project_id=" + encodeURIComponent(project),
      undefined,
      signal,
    );
    return response.task_templates ?? [];
  },
  readiness: async (workspace: Workspace, signal?: AbortSignal) => {
    const result = await request<StartReadiness>(
      `/workspaces/${encodeURIComponent(workspace.id)}/start-readiness`,
      undefined,
      signal,
    );
    requireProject([result], workspace.project_id);
    if (result.workspace_id !== workspace.id)
      throw new Error(
        "The startup check returned a different worker. Refresh and try again.",
      );
    return result;
  },
  update: (id: string) =>
    request<Workspace>(
      `/workspaces/${encodeURIComponent(id)}/update`,
      { idempotency_key: crypto.randomUUID() },
      undefined,
      95000,
    ),
  updatePreference: (id: string, enabled: boolean) =>
    request<Workspace>(
      `/workspaces/${encodeURIComponent(id)}/update-preference`,
      { enabled },
    ),
  delete: (id: string) =>
    request(`/workspaces/${encodeURIComponent(id)}/delete`, { confirm_id: id }),
  create: (payload: WorkspaceCreate, idempotency_key: string) =>
    request<Workspace>("/workspaces", { ...payload, idempotency_key }),
  settings: (id: string, payload: WorkspaceSettings) =>
    request<Workspace>(
      `/workspaces/${encodeURIComponent(id)}/settings`,
      payload,
    ),
  enableConsole: (id: string) =>
    request(`/workspaces/${encodeURIComponent(id)}/enable-t3`, {
      idempotency_key: crypto.randomUUID(),
    }),
  handoff: (
    source_id: string,
    source_path: string,
    destination_id: string,
    destination_path: string,
  ) =>
    request<{ bytes: number }>("/file-handoffs", {
      source_id,
      source_path,
      destination_id,
      destination_path,
    }),
  list: async (project: string, signal?: AbortSignal) => {
    const value = await request<{ items: Workspace[] }>(
      "/workspaces?project_id=" + encodeURIComponent(project),
      undefined,
      signal,
    );
    requireProject(
      value.items.filter((workspace) => workspace.shared !== true),
      project,
    );
    return value.items;
  },
  start: (id: string, idempotency_key: string = crypto.randomUUID()) =>
    request<StartResult>(`/workspaces/${encodeURIComponent(id)}/start`, {
      idempotency_key,
    }),
  stop: (id: string, idempotency_key: string = crypto.randomUUID()) =>
    request<Workspace>(`/workspaces/${encodeURIComponent(id)}/stop`, {
      idempotency_key,
    }),
  pair: (id: string) =>
    request<Pairing>(`/workspaces/${encodeURIComponent(id)}/desktop-pair`, {
      idempotency_key: crypto.randomUUID(),
    }),
};
export function workspaceOptions(project: string) {
  return {
    queryKey: keys.workspaces(project),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      workspacesApi.list(project, signal),
    refetchInterval: pollUnlessBlocked(10000),
    retry: retryTransient,
    retryOnMount: false,
    refetchOnWindowFocus: refocusUnlessBlocked,
    refetchOnReconnect: refocusUnlessBlocked,
    refetchOnMount: refocusUnlessBlocked,
  };
}

export function projectAgentStatus(agent?: Workspace) {
  if (!agent || agent.state === "STOPPED") return "On demand";
  if (workerActivityState(agent) === "BACKGROUND_ACTIVITY") return "Idle";
  if (agent.active_runs > 0 || agent.state === "BUSY") return "Working";
  if (agent.state === "UNKNOWN") return "Unknown";
  return agent.ready ? "Ready" : label(agent.state);
}

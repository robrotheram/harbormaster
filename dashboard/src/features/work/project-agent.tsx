import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { ErrorNotice, QueryErrorNotice } from "@/shared/components";
import { label } from "@/shared/format";
import { request, requireProject } from "@/shared/http";
import type { Workspace } from "@/shared/types";
import {
  projectAgentStatus,
  workspaceOptions,
  workspacesApi,
} from "@/features/workspaces/api";
import { capabilityOptions } from "@/features/delivery/capabilities";
import type { AgentModel } from "./api";
import { AgentModelPicker, useAgentModels } from "./agent-selection";

function agentAvailability(worker?: Workspace) {
  if (worker?.shared) return "Uses the shared workspace.";
  switch (projectAgentStatus(worker)) {
    case "Idle":
      return "The agent is idle. Background processes are keeping the worker running.";
    case "Working":
      return "Working on another task. Wait for it to finish or choose a different worker.";
    case "Unknown":
      return "Agent activity is unavailable.";
    case "Ready":
      return "Ready for work.";
    default:
      return "Starts automatically when you send work.";
  }
}

export function usePrepareAgent(project: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (worker?: Workspace) => {
      const target =
        worker ??
        (await request<Workspace>("/workspaces", {
          project_id: project,
          project_agent: true,
        }));
      if (!target.shared) requireProject([target], project);
      if (!target.id) throw new Error("Project agent unavailable");
      if (!target.ready) await workspacesApi.start(target.id);
      return target.id;
    },
    onSettled: () =>
      client.invalidateQueries({
        queryKey: workspaceOptions(project).queryKey,
      }),
  });
}

export function useAutomaticAgent(
  project: string,
  target: Workspace | undefined,
  needed: boolean,
) {
  const prepare = usePrepareAgent(project);
  const { mutate, reset, isIdle, isSuccess } = prepare;
  useEffect(() => {
    if (needed && !target?.ready && isIdle) mutate(target);
    if (isSuccess && target?.ready) reset();
  }, [needed, target, isIdle, isSuccess, mutate, reset]);
  return prepare;
}

export function useAgentTarget(
  project: string,
  assigned = "",
  automatic = false,
  prepareAutomatically = true,
) {
  const workers = useQuery(workspaceOptions(project));
  const capabilities = useQuery(capabilityOptions(project));
  const requireModel = !!capabilities.data?.requires_agent_selection;
  const [choice, setChoice] = useState("");
  const [model, setModel] = useState<{ id: string; selection: AgentModel }>();
  const eligible = (workers.data ?? []).filter(
    (w) =>
      (!w.agent_kind || w.agent_kind === "t3" || w.agent_kind === "codex") &&
      !w.retained_preview,
  );
  const id = automatic ? "" : assigned || choice;
  const worker = id
    ? eligible.find((w) => w.id === id)
    : eligible.find((w) => w.project_agent || w.shared);
  const prepare = useAutomaticAgent(
    project,
    worker,
    prepareAutomatically &&
      requireModel &&
      workers.isSuccess &&
      !id &&
      !worker?.shared,
  );
  const models = useAgentModels(worker?.ready ? worker.id : undefined);
  const catalog = models.data;
  const configured = catalog?.items.find(
    (option) =>
      option.provider === catalog.default_provider &&
      option.model === catalog.default_model,
  );
  // Only infer a model when all choices use the same subscription provider.
  const fallback =
    configured ??
    (catalog?.items.every(
      (item) => item.provider === catalog.items[0]?.provider,
    )
      ? catalog.items[0]
      : undefined);
  const preferred =
    model && model.id === worker?.id ? model.selection : undefined;
  const selection =
    preferred ??
    (requireModel && !id && !worker?.shared ? fallback : undefined);
  const available =
    workers.isSuccess && capabilities.isSuccess && (!id || !!worker);
  return {
    project,
    workers,
    capabilities,
    requireModel,
    prepare,
    assigned,
    choice,
    eligible,
    worker,
    models,
    selection,
    workspace: id,
    canSubmit:
      available &&
      !prepare.isPending &&
      (!requireModel ||
        (models.isSuccess &&
          !!selection?.model &&
          models.data.items.some(
            (m) =>
              m.provider === selection.provider && m.model === selection.model,
          ))),
    choose: (id: string) => {
      setChoice(id);
      setModel(undefined);
      prepare.reset();
    },
    select: (selection: AgentModel) => {
      if (worker) setModel({ id: worker.id, selection });
    },
  };
}

export function AgentOptions({
  target,
  pending,
  children,
}: {
  target: ReturnType<typeof useAgentTarget>;
  pending: boolean;
  children?: ReactNode;
}) {
  const {
    project,
    workers,
    capabilities,
    worker,
    eligible,
    choice,
    assigned,
    requireModel,
    prepare,
  } = target;
  const disabled = pending || prepare.isPending;
  const name =
    assigned || choice ? worker?.name || worker?.id : "Project Agent";
  const models = worker?.ready ? (
    <AgentModelPicker
      query={target.models}
      key={worker.id}
      workspace={worker.id}
      selection={target.selection}
      onChange={target.select}
      disabled={disabled}
      requireModel={requireModel}
    />
  ) : (
    <Button
      variant="outline"
      size="sm"
      type="button"
      disabled={
        disabled || !workers.isSuccess || (!!target.workspace && !worker)
      }
      onClick={() => prepare.mutate(worker)}
    >
      {prepare.isPending ? "Loading models…" : "Start agent to choose a model"}
    </Button>
  );
  return (
    <div className="space-y-3 text-sm">
      <div className="flex items-center gap-2 font-medium">
        <Bot className="size-4 text-primary" />
        {name || "Assigned worker unavailable"}
      </div>
      {workers.isSuccess &&
        (target.workspace && !worker ? (
          <p role="alert">The selected worker is unavailable.</p>
        ) : (
          <p className="text-xs text-muted-foreground">
            {agentAvailability(worker)}{" "}
            {!requireModel && !target.selection && "Uses the default model."}
          </p>
        ))}
      {requireModel && models}
      <details className="space-y-3">
        <summary className="cursor-pointer text-xs text-muted-foreground">
          Advanced options
        </summary>
        {!assigned && !worker?.shared && (
          <label className="grid gap-1 text-xs">
            Worker
            <NativeSelect
              aria-label="Worker"
              value={choice}
              disabled={disabled}
              onChange={(event) => target.choose(event.target.value)}
            >
              <option value="">Project Agent</option>
              {eligible
                .filter((w) => !w.project_agent)
                .map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name || w.id}
                    {!w.ready && w.state ? " (" + label(w.state) + ")" : ""}
                  </option>
                ))}
            </NativeSelect>
          </label>
        )}
        {!requireModel && models}
        {children}
      </details>
      {requireModel && worker && !worker.project_agent && (
        <Link
          className="text-xs underline"
          to="/projects/$projectId/workspaces/$workerId"
          params={{ projectId: project, workerId: worker.id }}
          search={{ panel: "settings", tab: "subscriptions" }}
        >
          Subscription settings
        </Link>
      )}
      <QueryErrorNotice query={workers} retrying={workers.isFetching} />
      <QueryErrorNotice query={capabilities} />
      {prepare.isError && <ErrorNotice error={prepare.error} />}
    </div>
  );
}

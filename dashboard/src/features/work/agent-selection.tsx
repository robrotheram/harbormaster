import { useQuery } from "@tanstack/react-query";
import { Popover } from "radix-ui";
import { SlidersHorizontal, ChevronDown, RefreshCw } from "lucide-react";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { TooltipButton } from "@/shared/tooltip-button";
import { request } from "@/shared/http";
import { label } from "@/shared/format";
import type { AgentModel } from "./api";

type Catalog = {
  workspace_id: string;
  default_provider?: string;
  default_model?: string;
  items: AgentModel[];
  reasoning_efforts?: Record<string, string[]>;
};
export function useAgentModels(workspace?: string) {
  return useQuery({
    queryKey: ["worker-models", workspace],
    queryFn: async ({ signal }) => {
      const data = await request<Catalog>(
        `/workspaces/${encodeURIComponent(workspace!)}/models`,
        undefined,
        signal,
      );
      if (data.workspace_id !== workspace || !Array.isArray(data.items))
        throw new Error("Model catalog unavailable");
      return data;
    },
    enabled: !!workspace,
    refetchInterval: 30000,
    retry: false,
  });
}

type SelectionProps = {
  workspace?: string;
  selection?: Partial<AgentModel>;
  onChange: (selection: AgentModel) => void;
  disabled?: boolean;
  compact?: boolean;
  requireModel?: boolean;
};

export function defaultAgentModel(catalog?: Catalog): AgentModel | undefined {
  const configured = catalog?.items.find(
    (option) =>
      option.provider === catalog.default_provider &&
      option.model === catalog.default_model,
  );
  // Only infer a model when all choices use the same subscription provider.
  return (
    configured ??
    (catalog?.items.every(
      (item) => item.provider === catalog.items[0]?.provider,
    )
      ? catalog.items[0]
      : undefined)
  );
}

export function AgentModelPicker({
  query,
  workspace,
  selection,
  onChange,
  disabled = false,
  compact = false,
  requireModel = false,
}: SelectionProps & { query: ReturnType<typeof useAgentModels> }) {
  const {
    provider = "",
    model = "",
    reasoning_effort: reasoning = "",
  } = selection ?? {};
  const {
    items: options = [],
    default_provider: defaultProvider = "",
    default_model: defaultModel = "",
  } = query.data ?? {};
  const value = provider && model ? JSON.stringify([provider, model]) : "";
  const available = (provider: string, model: string) =>
    options.some((item) => item.provider === provider && item.model === model);
  const defaultAvailable = available(defaultProvider, defaultModel);
  const known = available(provider, model);
  const activeProvider = provider || defaultProvider;
  const activeModel = model || defaultModel;
  const reasoningLevels =
    query.data?.reasoning_efforts?.[`${activeProvider}/${activeModel}`] ??
    (activeProvider === "codex"
      ? ["low", "medium", "high", "xhigh"]
      : activeProvider === "claude"
        ? ["low", "medium", "high", "xhigh", "max"]
        : []);
  function defaultLabel() {
    if (query.isError)
      return requireModel ? "Models unavailable" : "Worker default";
    if (query.isPending && workspace) return "Loading models…";
    if (!options.length)
      return query.data ? "No models available" : "Worker default";
    return defaultAvailable && !requireModel
      ? `${defaultModel} (worker default)`
      : "Choose a model";
  }
  const picker = (
    <div className="conversation-model-picker">
      <NativeSelect
        aria-label="Model"
        value={value}
        disabled={
          disabled ||
          !workspace ||
          query.isPending ||
          query.isError ||
          options.length === 0
        }
        title={
          query.isError && requireModel
            ? "Model list unavailable. Retry to choose a model."
            : query.isError
              ? "Model list unavailable. The worker default is still available; retry to choose a model."
              : "Model for this message"
        }
        onChange={(e) => {
          const [nextProvider, nextModel] = e.target.value
            ? (JSON.parse(e.target.value) as [string, string])
            : [defaultProvider, defaultModel];
          onChange({
            provider: nextProvider,
            model: nextModel,
            reasoning_effort: "",
          });
        }}
      >
        <option
          value=""
          disabled={requireModel || (!!query.data && !defaultAvailable)}
        >
          {defaultLabel()}
        </option>
        {value && !known && (
          <option value={value} disabled>
            {model} · {label(provider)}
          </option>
        )}
        {options.map((s) => (
          <option
            key={JSON.stringify([s.provider, s.model])}
            value={JSON.stringify([s.provider, s.model])}
          >
            {s.model} · {label(s.provider)}
          </option>
        ))}
      </NativeSelect>
      {activeModel &&
        (!requireModel || value) &&
        reasoningLevels.length > 0 && (
          <NativeSelect
            aria-label="Reasoning effort"
            value={reasoning}
            disabled={disabled || (!defaultAvailable && !known)}
            onChange={(event) =>
              onChange({
                provider: activeProvider,
                model: activeModel,
                reasoning_effort: event.target.value,
              })
            }
          >
            <option value="">Default reasoning</option>
            {reasoning && !reasoningLevels.includes(reasoning) && (
              <option value={reasoning} disabled>
                {label(reasoning)}
              </option>
            )}
            {reasoningLevels.map((level) => (
              <option key={level} value={level}>
                {label(level)} reasoning
              </option>
            ))}
          </NativeSelect>
        )}
      {query.isError && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Retry loading models"
          title="Retry loading models"
          onClick={() => void query.refetch()}
        >
          <RefreshCw size={14} />
        </Button>
      )}
    </div>
  );
  if (!compact) return picker;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <TooltipButton
          type="button"
          variant="ghost"
          size="sm"
          className="thread-model-trigger"
          aria-label={`Choose model: ${activeModel || "Model"}`}
          disabled={disabled}
        >
          <SlidersHorizontal size={14} />
          <span>{activeModel || "Choose model"}</span>
          <ChevronDown size={12} />
        </TooltipButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="thread-model-popover"
          aria-label="Model settings"
          side="top"
          align="start"
          sideOffset={10}
        >
          {picker}
          {query.isError && (
            <p role="alert">
              {requireModel
                ? "Retry loading the model list to choose a model."
                : "The model list is unavailable. You can continue with the configured model or retry loading the list."}
            </p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

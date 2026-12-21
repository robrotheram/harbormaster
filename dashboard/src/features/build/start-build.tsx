import { Checkbox } from "@/components/ui/checkbox";
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  useIsMutating,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { Bot, FolderGit2, Plus, SlidersHorizontal } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { boardKey } from "@/features/delivery/board-api";
import { featureKey, type Feature } from "@/features/delivery/feature-api";
import { AgentModelPicker } from "@/features/work/agent-selection";
import { workKeys } from "@/features/work/api";
import { usePersonalWork } from "@/features/work/personal-work";
import { useAgentTarget } from "@/features/work/project-agent";
import { briefText } from "@/features/work/thread-feature";
import {
  projectAgentStatus,
  workspaceOptions,
  workspacesApi,
} from "@/features/workspaces/api";
import {
  ErrorNotice,
  QueryErrorNotice,
  useRequestKey,
} from "@/shared/components";
import { APIError } from "@/shared/http";
import type { Project } from "@/shared/types";
import { buildSpacesKey, type BuildSpace } from "./api";
import { launchBuild, workspaceName, type BuildReceipt } from "./build-launch";
import "./start-build.css";

type StartProps = { project: Project; space?: BuildSpace; feature?: Feature };

export function StartBuild(props: StartProps) {
  const scope =
    "build:" + [props.project.id, props.space?.id, props.feature?.id].join(":");
  return <BuildForm {...props} scope={scope} key={scope} />;
}

function BuildForm({
  project,
  space,
  feature,
  scope,
}: StartProps & { scope: string }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const settingsId = useId();
  const [showOptions, setShowOptions] = useState(false);
  const request = useRef<HTMLTextAreaElement>(null);
  const addingAgent = useLocation({ select: (l) => l.hash === "add-agent" });
  useEffect(() => {
    if (space && addingAgent) request.current?.focus();
  }, [space?.id, addingAgent]);
  const { drafts, setThreadFilters } = usePersonalWork();
  const prompt = useSyncExternalStore(drafts.subscribe, () =>
    drafts.get(scope),
  );
  const nameKey = scope + ":name";
  const name = useSyncExternalStore(drafts.subscribe, () =>
    drafts.get(nameKey),
  );
  const [includeBrief, setIncludeBrief] = useState(true);
  const receiptKey = scope + ":receipt";
  const saved = useSyncExternalStore(drafts.subscribe, () =>
    drafts.get(receiptKey),
  );
  const previous: BuildReceipt | undefined = saved
    ? JSON.parse(saved)
    : undefined;
  const save = (receipt: BuildReceipt) =>
    drafts.set(receiptKey, JSON.stringify(receipt));
  // A visit to the workspace list must not wake the Project Agent.
  const target = useAgentTarget(
    project.id,
    previous?.work ? previous.workspace : "",
    false,
    false,
  );
  const { worker, capabilities, workers, prepare, models, requireModel } =
    target;
  const busy = projectAgentStatus(worker) === "Working";
  const availableWorker =
    busy && !worker?.shared
      ? target.eligible.find(
          (w) =>
            !w.shared &&
            w.ready &&
            w.id !== worker?.id &&
            ["Ready", "Idle"].includes(projectAgentStatus(w)),
        )
      : undefined;
  const model = previous?.work ? previous.selection : target.selection;
  const workerName = target.workspace
    ? worker?.name || target.workspace
    : "Project Agent";
  const selectionKey = useRequestKey();
  const parallel = useMutation({
    mutationFn: async () => {
      const key = selectionKey({ project: project.id, worker: worker?.id });
      const created = await workspacesApi.create(
        {
          project_id: project.id,
          name: "Build worker " + key.slice(0, 6),
          template_id: "development-v1",
          agent_kind: "codex",
        },
        key,
      );
      if (!created.id || created.project_id !== project.id || created.shared)
        throw new APIError("NOT_FOUND_OR_FORBIDDEN", 403);
      return created;
    },
    onSuccess: async (created) => {
      target.choose(created.id);
      await client.invalidateQueries({
        queryKey: workspaceOptions(project.id).queryKey,
      });
      if (requireModel && !created.ready) prepare.mutate(created);
    },
  });
  const instruction = [
    prompt.trim(),
    feature && includeBrief && briefText(feature),
  ]
    .filter(Boolean)
    .join("\n\n");
  const tooLong = new TextEncoder().encode(instruction).length > 16000;
  const mutationKey = ["project", project.id, "start-build", scope] as const;
  const starting = useIsMutating({ mutationKey }) > 0;
  const launch = useMutation({
    mutationKey,
    gcTime: 0,
    mutationFn: async () => {
      const receipt: BuildReceipt =
        previous &&
        (previous.work ||
          (previous.workspace === target.workspace &&
            JSON.stringify(previous.selection) === JSON.stringify(model)))
          ? previous
          : {
              createKey: crypto.randomUUID(),
              spaceId: space?.id ?? crypto.randomUUID(),
              workspace: target.workspace,
              selection: model,
            };
      save(receipt);
      return launchBuild(
        project.id,
        receipt,
        space ? undefined : workspaceName(name.trim() || prompt),
        instruction,
        feature,
        save,
      );
    },
    onSuccess: (work) => {
      if (drafts.get(scope) === prompt) drafts.set(scope, "");
      drafts.set(nameKey, "");
      drafts.set(receiptKey, "");
      if (
        drafts.get(work) === instruction ||
        drafts.get(work) === previous?.instruction
      )
        drafts.set(work, "");
    },
    onError: () => {
      const progress: BuildReceipt | undefined = JSON.parse(
        drafts.get(receiptKey) || "null",
      );
      if (
        progress?.work &&
        (!drafts.get(progress.work) ||
          drafts.get(progress.work) === previous?.instruction)
      )
        drafts.set(progress.work, instruction);
    },
    onSettled: async () => {
      const keys = [
        workKeys.list(project.id),
        boardKey(project.id),
        workspaceOptions(project.id).queryKey,
        buildSpacesKey(project.id),
        ...(feature ? [featureKey(project.id)] : []),
      ];
      await Promise.all(
        keys.map((queryKey) => client.invalidateQueries({ queryKey })),
      );
    },
  });
  const pending = starting || launch.isPending;
  // Linking the 16th task fills the feature, but that same launch still needs
  // to send its first message and must remain retryable if the send fails.
  const full =
    feature &&
    feature.work_ids.length >= 16 &&
    !(previous?.work && feature.work_ids.includes(previous.work));
  const limitNotice = full && !pending && (
    <p role="alert">
      This feature already has 16 tasks. Open an existing task to continue.
    </p>
  );
  if (limitNotice && !previous?.work) return limitNotice;
  const locked = pending || parallel.isPending || prepare.isPending;
  const denied = capabilities.data?.can_start === false;
  const replay = previous?.sendKey && previous.instruction === instruction;
  const canBuild =
    !!prompt.trim() &&
    !locked &&
    !tooLong &&
    !full &&
    capabilities.isSuccess &&
    !denied &&
    (!(busy && worker?.project_agent) || !!replay) &&
    (!!previous?.work || target.canSubmit);
  function submit() {
    if (!canBuild) return;
    const origin = location.href;
    launch.mutate(undefined, {
      onSuccess: (work) => {
        if (location.href !== origin) return;
        setThreadFilters({ term: "", stage: "all", workspace: "", limit: 20 });
        void navigate({
          to: "/projects/$projectId/$section",
          params: { projectId: project.id, section: "work" },
          search: { work, view: "workspace" },
        });
      },
    });
  }
  const createWorker = !previous?.work &&
    !worker?.shared &&
    workers.isSuccess &&
    capabilities.data?.can_start && (
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={locked}
        onClick={() => parallel.mutate()}
      >
        <Plus aria-hidden />
        {parallel.isPending ? "Creating worker…" : "Create parallel worker"}
      </Button>
    );
  const modelPicker = worker?.ready ? (
    <AgentModelPicker
      key={worker.id}
      query={models}
      workspace={worker.id}
      selection={model}
      onChange={target.select}
      disabled={locked || !!previous?.work}
      requireModel={requireModel}
    />
  ) : (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={
        locked ||
        !capabilities.data?.can_start ||
        !workers.isSuccess ||
        (!!target.workspace && !worker)
      }
      onClick={() => prepare.mutate(worker)}
    >
      {prepare.isPending ? "Loading models…" : "Start worker to choose model"}
    </Button>
  );
  return (
    <form
      className="build-launch"
      aria-label="Start building"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="build-prompt">
        <Textarea
          ref={request}
          id={space ? "add-agent" : undefined}
          className="build-request"
          aria-label="What do you want to build?"
          aria-keyshortcuts="Control+Enter Meta+Enter"
          placeholder="What do you want to build?"
          value={prompt}
          disabled={pending}
          rows={2}
          onChange={(event) => drafts.set(scope, event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.metaKey || event.ctrlKey) &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              submit();
            }
          }}
        />
        {feature && (
          <label className="build-brief">
            <Checkbox
              checked={includeBrief}
              disabled={pending}
              onCheckedChange={(checked) => setIncludeBrief(checked === true)}
            />
            Include brief {feature.brief} in this request
          </label>
        )}
        <div className="build-toolbar">
          <div className="build-target" title={workerName}>
            <Bot size={16} aria-hidden />
            <span>{workerName}</span>
            {(!requireModel || previous?.work) && (
              <span>
                {model?.model || models.data?.default_model || "Default model"}
              </span>
            )}
          </div>
          {requireModel && !previous?.work && modelPicker}
          {(!previous?.work || (!space && !previous.attached)) && (
            <>
              <TooltipButton
                aria-label="Advanced options"
                aria-expanded={showOptions}
                aria-controls={settingsId}
                size="icon"
                variant="ghost"
                onClick={() => setShowOptions(!showOptions)}
              >
                <SlidersHorizontal aria-hidden />
              </TooltipButton>
              <div
                id={settingsId}
                className="build-settings"
                hidden={!showOptions}
              >
                {!space && (
                  <label>
                    Workspace name
                    <Input
                      disabled={pending || !!previous?.attached}
                      aria-label="Workspace name"
                      value={name}
                      onKeyDown={(event) => {
                        // Finishing the optional name must not start a run.
                        if (event.key === "Enter") event.preventDefault();
                      }}
                      placeholder={
                        prompt.trim()
                          ? workspaceName(prompt)
                          : "Use the first line of your request"
                      }
                      onChange={(e) =>
                        drafts.set(
                          nameKey,
                          Array.from(e.currentTarget.value)
                            .slice(0, 100)
                            .join(""),
                        )
                      }
                    />
                  </label>
                )}
                {!worker?.shared && !previous?.work && (
                  <label>
                    Worker
                    <NativeSelect
                      aria-label="Worker"
                      disabled={locked}
                      value={target.choice}
                      onChange={(event) => target.choose(event.target.value)}
                    >
                      <option value="">Project Agent</option>
                      {target.eligible
                        .filter((w) => !w.project_agent)
                        .map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name || w.id} · {projectAgentStatus(w)}
                          </option>
                        ))}
                    </NativeSelect>
                  </label>
                )}
                {!requireModel && !previous?.work && modelPicker}
                {!busy && createWorker}
              </div>
            </>
          )}
          <Button className="build-send" type="submit" disabled={!canBuild}>
            {pending
              ? "Starting…"
              : previous
                ? "Retry build"
                : space && !feature
                  ? "Add agent"
                  : "Build"}
          </Button>
        </div>
      </div>
      {tooLong && (
        <p role="alert">
          This request exceeds 16 kB. Shorten your instructions
          {feature && includeBrief ? " or remove the attached brief" : ""}.
        </p>
      )}
      {limitNotice}
      {!!project.repositories?.length && !feature && (
        <div className="flex min-w-0 items-start gap-1.5 text-xs leading-5 text-muted-foreground sm:justify-end">
          <FolderGit2 className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span className="[overflow-wrap:anywhere]">
            {project.repositories.map((r) => r.name).join(" · ")}
          </span>
        </div>
      )}
      {busy && !previous?.work && (
        <div className="build-busy">
          <span>
            {workerName} is busy. Choose another worker to run in parallel.
          </span>
          {availableWorker && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="max-w-full"
              disabled={locked}
              onClick={() =>
                target.choose(
                  availableWorker.project_agent ? "" : availableWorker.id,
                )
              }
            >
              <span className="truncate">
                Use {availableWorker.name || availableWorker.id}
              </span>
            </Button>
          )}
          {createWorker}
        </div>
      )}
      {denied && <p role="alert">{capabilities.data?.start_reason}</p>}
      {target.workspace && workers.isSuccess && !worker && (
        <p role="alert">The selected worker is unavailable.</p>
      )}
      {requireModel && models.isSuccess && !models.data.items.length && (
        <Link
          className="underline"
          to="/connections"
          search={{ tab: "agents" }}
        >
          Check agent subscriptions
        </Link>
      )}
      <QueryErrorNotice query={workers} retrying={workers.isFetching} />
      <QueryErrorNotice query={capabilities} />
      {parallel.error && <ErrorNotice error={parallel.error} />}
      {prepare.error && <ErrorNotice error={prepare.error} />}
      {launch.error && <ErrorNotice error={launch.error} />}
      {previous?.work && !pending && (
        <div className="build-busy">
          <span>
            {full
              ? "Your request is saved in a separate chat."
              : "Retry to continue this request in the same chat."}
          </span>
          <Link
            className="underline"
            to="/projects/$projectId/$section"
            params={{ projectId: project.id, section: "work" }}
            search={{ work: previous.work }}
          >
            Open draft
          </Link>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              drafts.set(receiptKey, "");
              launch.reset();
              target.choose("");
            }}
          >
            Start over
          </Button>
        </div>
      )}
    </form>
  );
}

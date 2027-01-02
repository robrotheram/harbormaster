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
  useQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { Bot, FolderGit2, Plus, Settings } from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { boardKey } from "@/features/delivery/board-api";
import { featureKey, type Feature } from "@/features/delivery/feature-api";
import { AgentModelPicker } from "@/features/work/agent-selection";
import { workKeys, workOptions } from "@/features/work/api";
import { usePersonalWork } from "@/features/work/personal-work";
import {
  agentMessagePlaceholder,
  workProfiles,
} from "@/features/work/profiles";
import { useMessagePlaceholder } from "@/features/work/thread-composer";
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
import {
  buildScope,
  launchBuild,
  workspaceName,
  type BuildReceipt,
} from "./build-launch";
import { spaceWorker } from "./use-build-spaces";
import "./start-build.css";

type StartProps = { project: Project; space?: BuildSpace; feature?: Feature };

export function StartBuild(props: StartProps) {
  const scope = buildScope(
    props.project.id,
    props.space?.id,
    props.feature?.id,
  );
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
  const { drafts, focusComposer, setThreadFilters } = usePersonalWork();
  const createOnly = !space && !feature;
  const prompt = useSyncExternalStore(drafts.subscribe, () =>
    createOnly ? "" : drafts.get(scope),
  );
  const nameKey = scope + ":name";
  const name = useSyncExternalStore(drafts.subscribe, () =>
    drafts.get(nameKey),
  );
  const profileKey = scope + ":profile";
  const profile = useSyncExternalStore(drafts.subscribe, () =>
    drafts.get(profileKey),
  );
  const [includeBrief, setIncludeBrief] = useState(true);
  const receiptKey = scope + ":receipt";
  const saved = useSyncExternalStore(drafts.subscribe, () =>
    drafts.get(receiptKey),
  );
  const previous: BuildReceipt | undefined = saved
    ? JSON.parse(saved)
    : undefined;
  const kind = feature
    ? "software"
    : previous?.work
      ? previous.kind
      : (workProfiles.find((p) => p.kind === profile)?.kind ?? "software");
  const placeholder = useMessagePlaceholder(agentMessagePlaceholder(kind));
  const save = (receipt: BuildReceipt) =>
    drafts.set(receiptKey, JSON.stringify(receipt));
  const bound = !!space?.work_ids.length;
  const tasks = useQuery({ ...workOptions(project.id), enabled: bound });
  const assigned = bound
    ? spaceWorker(space, new Map(tasks.data?.map((item) => [item.id, item])))
    : "";
  // A visit to the workspace list must not wake the Project Agent.
  const target = useAgentTarget(
    project.id,
    previous?.work ? previous.workspace : assigned,
    false,
    false,
  );
  const { worker, capabilities, workers, prepare, models, requireModel } =
    target;
  const workspace = bound ? (worker?.id ?? target.workspace) : target.workspace;
  const busy = projectAgentStatus(worker) === "Working";
  const availableWorker =
    !bound && busy && !worker?.shared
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
          (previous.kind === kind &&
            previous.workspace === workspace &&
            JSON.stringify(previous.selection) === JSON.stringify(model)))
          ? previous
          : {
              createKey: crypto.randomUUID(),
              spaceId: space?.id ?? crypto.randomUUID(),
              workspace,
              kind,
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
      drafts.set(profileKey, "");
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
    !locked &&
    assigned !== undefined &&
    !tooLong &&
    !full &&
    capabilities.isSuccess &&
    !denied &&
    (createOnly
      ? target.available
      : !!prompt.trim() &&
        (!(busy && (bound || worker?.project_agent)) || !!replay) &&
        (!!previous?.work || target.canSubmit));
  function submit() {
    if (!canBuild) return;
    const origin = location.href;
    launch.mutate(undefined, {
      onSuccess: (work) => {
        if (location.href !== origin) return;
        if (createOnly) focusComposer.current = work;
        setThreadFilters({ term: "", stage: "all", workspace: "", limit: 20 });
        void navigate({
          to: "/projects/$projectId/$section",
          params: { projectId: project.id, section: "work" },
          search: { work, view: createOnly ? "conversation" : "workspace" },
        });
      },
    });
  }
  const createWorker = !bound &&
    !previous?.work &&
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
      compact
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
        assigned === undefined ||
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
        {!createOnly && (
          <Textarea
            ref={request}
            id={space ? "add-agent" : undefined}
            className="build-request"
            aria-label="Message to your agent"
            aria-keyshortcuts="Control+Enter Meta+Enter"
            placeholder={placeholder}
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
        )}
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
            {previous?.work && (
              <span>
                {model?.model || models.data?.default_model || "Default model"}
              </span>
            )}
          </div>
          {!feature && (
            <NativeSelect
              aria-label="Work profile"
              wrapperClassName="build-profile"
              className="text-xs"
              value={kind}
              disabled={locked || !!previous?.work}
              onChange={(event) => drafts.set(profileKey, event.target.value)}
            >
              {workProfiles.map(({ kind, label }) => (
                <option key={kind} value={kind}>
                  {label}
                </option>
              ))}
            </NativeSelect>
          )}
          {!previous?.work &&
            (bound || worker?.ready || requireModel) &&
            modelPicker}
          {!bound && (!previous?.work || (!space && !previous.attached)) && (
            <>
              <TooltipButton
                aria-label="Advanced options"
                aria-expanded={showOptions}
                aria-controls={settingsId}
                size="icon"
                variant="ghost"
                onClick={() => setShowOptions(!showOptions)}
              >
                <Settings aria-hidden />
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
                      placeholder={workspaceName(prompt)}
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
                {!worker?.ready &&
                  !requireModel &&
                  !previous?.work &&
                  modelPicker}
                {!busy && createWorker}
                {!!project.repositories?.length && !feature && (
                  <div className="flex basis-full min-w-0 items-start gap-1.5 text-xs leading-5 text-muted-foreground">
                    <FolderGit2
                      className="mt-0.5 size-3.5 shrink-0"
                      aria-hidden
                    />
                    <span className="[overflow-wrap:anywhere]">
                      {project.repositories.map((r) => r.name).join(" · ")}
                    </span>
                  </div>
                )}
              </div>
            </>
          )}
          <Button className="build-send" type="submit" disabled={!canBuild}>
            {createOnly
              ? pending
                ? "Creating…"
                : previous
                  ? "Retry creation"
                  : "Create workspace"
              : pending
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
      {busy && !previous?.work && (
        <div className="build-busy">
          <span>
            {workerName} is busy.{" "}
            {bound
              ? "You can send this request when the current run finishes."
              : "Choose another worker to run in parallel."}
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
      {bound && assigned === undefined && !tasks.isPending && (
        <p role="alert">
          Refresh this workspace to check its worker before adding an agent.
        </p>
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

import { usePersonalWork } from "./personal-work";
import {
  ThreadPanelLayout,
  ThreadRowTooltip,
  ThreadListControls,
  ThreadStatusFilter,
} from "./thread-panel";
import { AgentSelection } from "./agent-selection";
import { conversationTitle } from "./conversation-title";
import { useThreadTitles } from "./thread-titles";
import {
  useState,
  useEffect,
  type ReactNode,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  MessageSquare,
  ChevronDown,
  FlaskConical,
  Globe,
  Monitor,
  Newspaper,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import {
  ErrorNotice,
  QueryErrorNotice,
  Form,
  useRequestKey,
} from "@/shared/components";
import { date, label } from "@/shared/format";
import type { Project } from "@/shared/types";
import { workspaceOptions } from "@/features/workspaces/api";
import { WorkConversation } from "./work-thread";
import {
  workApi,
  workKeys,
  workOptions,
  type WorkItem,
  type AgentModel,
} from "./api";
import { startsInWorkspace, workProfiles, type WorkProfile } from "./profiles";
import { stages, workStage, workStatus, type WorkStage } from "./stages";

const webThread = { label: "Web", Icon: Globe };
const researchThread = { label: "Research", Icon: FlaskConical };
const threadTypes = {
  software: webThread,
  desktop: { label: "Desktop", Icon: Monitor },
  research: researchThread,
  "data-science": researchThread,
  digest: { label: "Digest", Icon: Newspaper },
} satisfies Record<WorkItem["kind"], typeof webThread>;

const threadFilters = [
  ...stages,
  { id: "archived", label: "Archived" },
] as const;
type ThreadFilter = WorkStage | "archived";

export function Work({ project }: { project: Project }) {
  return <ProjectConversations key={project.id} project={project} />;
}
function ProjectConversations({ project }: { project: Project }) {
  const navigate = useNavigate();
  const search = useSearch({ strict: false });
  const personal = usePersonalWork();
  const badges = useSyncExternalStore(
    personal.drafts.subscribe,
    personal.drafts.badges,
  );
  const selected = search.work ?? personal.lastThread;
  useEffect(() => {
    personal.setLastThread(selected);
  }, [selected]);
  const query = useQuery(workOptions(project.id));
  const [filter, setFilter] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(20);
  const [stage, setStage] = useState<ThreadFilter>("all");
  const [worklist, setWorklist] = useState(false);
  const select = (id: string, openWorkspace = false) => {
    setWorklist(false);
    navigate({
      to: "/projects/$projectId/$section",
      params: { projectId: project.id, section: "work" },
      search: { work: id, view: openWorkspace ? "workspace" : undefined },
    });
  };
  // Preserve the first-seen order across polls. New threads join newest first.
  const order = useRef(new Map<string, number>());
  const items = useMemo(() => {
    const rank = order.current;
    const threads = (query.data ?? []).filter(
      (item) => item.workspace_id !== "" || item.specification_path !== "",
    );
    const added = threads
      .filter((item) => !rank.has(item.id))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    for (const item of added) rank.set(item.id, rank.size);
    return threads.sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  }, [query.data]);
  const term = filter.trim().toLowerCase();
  const counts = new Map<ThreadFilter, number>();
  const eligible = items.filter((item) => {
    const state = item.archived ? "archived" : workStage(item.state);
    counts.set(state, (counts.get(state) ?? 0) + 1);
    return stage === "all" ? !item.archived : stage === state;
  });
  counts.set("all", items.length - (counts.get("archived") ?? 0));
  const selectedItem = items.find((item) => item.id === selected);
  const candidates = term ? eligible : eligible.slice(0, visibleLimit);
  const titleItems = selectedItem
    ? [selectedItem, ...candidates.filter((item) => item !== selectedItem)]
    : candidates;
  const titleState = useThreadTitles(project.id, titleItems);
  const titles = titleState.titles;
  const matches = !term
    ? eligible
    : eligible.filter((i) =>
        [
          titles.get(i.id) || conversationTitle(i),
          i.specification_path,
          i.id,
          i.kind,
          threadTypes[i.kind]?.label || "",
          workProfiles.find((profile) => profile.kind === i.kind)?.label || "",
          titleState.cards.get(i.id)?.owner || "",
        ].some((v) => v.toLowerCase().includes(term)),
      );
  const visible = matches.slice(0, visibleLimit);
  const filters = threadFilters.map(({ id, label }) => {
    const count =
      query.isPending || query.isError ? "—" : (counts.get(id) ?? 0);
    return { id, label: `${id === "all" ? "All threads" : label} (${count})` };
  });
  const renderThread = (item: WorkItem, compact = false) => {
    const title = titles.get(item.id) || conversationTitle(item);
    const owner = titleState.cards.get(item.id)?.owner;
    const { label: type, Icon } = threadTypes[item.kind] ?? {
      label: label(item.kind),
      Icon: MessageSquare,
    };
    const status = workStatus(item.state);
    const hasDraft = badges.has(item.id);
    const details = [type, label(status), hasDraft && "Unsent draft"]
      .filter(Boolean)
      .join(". ");
    const icon = (
      <span className="thread-type-icon" aria-hidden="true">
        <Icon size={15} />
      </span>
    );
    const rowDetails = (
      <>
        <span className="thread-list-content">
          <span className="conversation-work-name">{title}</span>
          {(owner || hasDraft) && (
            <span className="conversation-work-meta">
              {hasDraft && <span className="thread-draft">Draft</span>}
              {owner && (
                <span className="truncate" title={owner}>
                  {owner}
                </span>
              )}
            </span>
          )}
        </span>
        <span className="thread-list-trailing">
          <time dateTime={item.created_at} title={date(item.created_at)}>
            {new Date(item.created_at).toLocaleDateString(undefined, {
              month: "short",
              day: "numeric",
            })}
          </time>
          <span
            className="thread-state"
            data-stage={workStage(item.state)}
            data-state={status}
            aria-hidden="true"
          />
        </span>
      </>
    );
    const button = (
      <button
        key={item.id}
        className={`conversation-work-item ${compact ? "" : "thread-row"} ${selected === item.id ? "is-selected" : ""}`}
        onClick={() => select(item.id)}
        aria-label={compact ? title : undefined}
        aria-pressed={selected === item.id}
        aria-description={details}
        title={
          compact
            ? undefined
            : [
                title,
                details,
                date(item.created_at),
                title === "Untitled conversation" && item.id,
              ]
                .filter(Boolean)
                .join("\n")
        }
      >
        {icon}
        {!compact && rowDetails}
      </button>
    );
    return compact ? (
      <ThreadRowTooltip
        key={item.id}
        description={[
          details,
          owner && `Assigned to ${owner}`,
          date(item.created_at),
        ]
          .filter(Boolean)
          .join(". ")}
        details={
          <>
            {icon}
            {rowDetails}
          </>
        }
      >
        {button}
      </ThreadRowTooltip>
    ) : (
      button
    );
  };
  const renderWorkList = (hideButton?: ReactNode) => (
    <aside className="conversation-worklist" aria-label="Threads">
      <ThreadListControls
        onNew={() => select("")}
        hideButton={hideButton}
        searchProps={{
          value: filter,
          onChange: (e) => {
            setFilter(e.target.value);
            setVisibleLimit(20);
          },
        }}
      />
      <ThreadStatusFilter
        options={filters}
        value={stage}
        onChange={(value) => {
          setStage(value);
          setVisibleLimit(20);
        }}
      />
      {(filter || stage !== "all") && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setFilter("");
            setStage("all");
            setVisibleLimit(20);
          }}
        >
          Clear filters
        </Button>
      )}
      <QueryErrorNotice query={query} retrying={query.isFetching} />
      {query.isPending && <p role="status">Loading work…</p>}
      <div className="conversation-work-items">
        {!!term && titleState.pending > 0 && (
          <p className="conversation-muted px-2 py-2" role="status">
            Searching thread titles… {titleItems.length - titleState.pending} of{" "}
            {titleItems.length} checked.
          </p>
        )}
        {titleState.failed > 0 && (
          <div className="conversation-muted px-2 py-2" role="status">
            <p>
              Could not load the first message for {titleState.failed}{" "}
              {titleState.failed === 1 ? "thread" : "threads"} to show{" "}
              {titleState.failed === 1 ? "its title" : "their titles"}.{" "}
              {term
                ? "Search results may be incomplete."
                : "You can still open the conversation from the list."}
            </p>
            <Button
              variant="outline"
              size="sm"
              className="mt-2"
              disabled={titleState.retrying || titleState.pending > 0}
              onClick={() => void titleState.retry()}
            >
              {titleState.retrying ? "Retrying titles…" : "Retry titles"}
            </Button>
          </div>
        )}
        {visible.map((item) => renderThread(item))}
        {matches.length > 0 && (
          <div className="px-2 py-3 text-center">
            <p className="conversation-muted" role="status">
              Showing {visible.length} of {matches.length}{" "}
              {term && titleState.failed > 0 ? "available " : ""}
              {term
                ? matches.length === 1
                  ? "match"
                  : "matches"
                : matches.length === 1
                  ? "thread"
                  : "threads"}
              {term && titleState.pending > 0 ? " so far" : ""}
            </p>
            {visible.length < matches.length && (
              <Button
                variant="outline"
                size="sm"
                className="mt-2 w-full"
                onClick={() => setVisibleLimit((limit) => limit + 20)}
              >
                Show more threads
              </Button>
            )}
          </div>
        )}
        {!query.isPending &&
          !query.isError &&
          !titleState.pending &&
          !visible.length && (
            <p className="conversation-muted">
              {items.length
                ? titleState.failed && term
                  ? "No matches in the available titles. Try an ID or file name, or retry titles."
                  : "No threads match these filters."
                : "Your conversations and their runs will appear here."}
            </p>
          )}
      </div>
    </aside>
  );
  return (
    <div className="work-page">
      <h1 className="sr-only">Project work</h1>
      <ThreadPanelLayout
        hasConversation={!!selected}
        preference="thread"
        worklist={worklist}
        setWorklist={setWorklist}
        renderList={renderWorkList}
        renderCompact={(usesDrawer) => (
          <>
            {visible.map((item) => renderThread(item, true))}
            {visible.length < matches.length && (
              <Button
                variant="ghost"
                size="icon"
                className={usesDrawer ? "size-11" : undefined}
                aria-label="Show more threads"
                title="Show more threads"
                onClick={() => setVisibleLimit((limit) => limit + 20)}
              >
                <ChevronDown size={16} />
              </Button>
            )}
          </>
        )}
      >
        {(mobileSwitch) =>
          selected ? (
            <WorkConversation
              mobileThreadSwitch={mobileSwitch}
              key={selected}
              project={project}
              id={selected}
              title={titles.get(selected)}
              owner={titleState.cards.get(selected)?.owner}
              onArchiveChange={(archived) => {
                if (archived) select("");
                else setStage("all");
              }}
            />
          ) : (
            <div className="new-thread-surface">
              <NewConversation
                project={project}
                onCreated={(item) => {
                  personal.focusComposer.current = item.id;
                  if (stage === "archived") setStage("all");
                  select(item.id, startsInWorkspace(item.kind));
                }}
              />
            </div>
          )
        }
      </ThreadPanelLayout>
    </div>
  );
}

function NewConversation({
  project,
  onCreated,
}: {
  project: Project;
  onCreated: (item: WorkItem) => void;
}) {
  const [selection, setSelection] = useState<AgentModel>();
  const [workspace, setWorkspace] = useState<string>();
  const [defaultModelConfirmed, setDefaultModelConfirmed] = useState(false);
  const [kind, setKind] = useState<WorkProfile>("software");
  const [outputs, setOutputs] = useState("");
  const workers = useQuery(workspaceOptions(project.id));
  const availableWorkers =
    workers.data?.filter(
      (w) => w.agent_kind !== "hermes" && !w.retained_preview,
    ) || [];
  const selectedWorkspace =
    workspace ??
    (availableWorkers.find((w) => w.ready)?.id ||
      availableWorkers[0]?.id ||
      "");
  const automaticWorker =
    !selectedWorkspace && (workspace === "" || workers.isSuccess);
  const key = useRequestKey();
  const client = useQueryClient();
  const outputPaths = outputs
    .split(/\r?\n/)
    .map((path) => path.trim())
    .filter(Boolean);
  const tooManyOutputs = outputPaths.length > 32;
  const mutation = useMutation({
    mutationFn: () => {
      const payload = {
        project_id: project.id,
        workspace_id: selectedWorkspace,
        ...selection,
        reasoning_effort: selection?.reasoning_effort || undefined,
        empty_thread: true as const,
        kind,
        artifact_paths: outputPaths,
      };
      return workApi.create(payload, key(payload));
    },
    onSuccess: async (item) => {
      await client.invalidateQueries({ queryKey: workKeys.list(project.id) });
      await client.invalidateQueries({
        queryKey: ["project", project.id, "workspaces"],
      });
      onCreated(item);
    },
  });
  const canSend =
    !mutation.isPending &&
    (automaticWorker
      ? defaultModelConfirmed
      : !!(selectedWorkspace && selection?.provider && selection.model)) &&
    !tooManyOutputs;
  return (
    <section className="conversation-new" aria-label="New work conversation">
      <h2 className="conversation-intro">New thread</h2>
      <Form
        onSubmit={() => {
          if (canSend) mutation.mutate();
        }}
      >
        {automaticWorker ? (
          <NativeSelect
            aria-label="Model"
            value={defaultModelConfirmed ? "worker-default" : ""}
            onChange={(e) => {
              setWorkspace("");
              setDefaultModelConfirmed(e.target.value === "worker-default");
            }}
            disabled={mutation.isPending}
          >
            <option value="" disabled>
              Choose a model
            </option>
            <option value="worker-default">
              Use the new worker’s default model
            </option>
          </NativeSelect>
        ) : (
          <AgentSelection
            workspace={selectedWorkspace}
            selection={selection}
            onChange={(next) => {
              setWorkspace(selectedWorkspace);
              setSelection(next);
            }}
            disabled={mutation.isPending}
            requireModel
          />
        )}
        <div className="conversation-new-options">
          <label>
            Worker
            <NativeSelect
              aria-label="Worker"
              value={selectedWorkspace}
              onChange={(e) => {
                setWorkspace(e.target.value);
                setDefaultModelConfirmed(false);
                setSelection(undefined);
              }}
              disabled={mutation.isPending}
            >
              <option value="">Automatic worker</option>
              {availableWorkers.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name || w.id}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label>
            Work profile
            <NativeSelect
              aria-label="Work profile"
              value={kind}
              onChange={(e) => setKind(e.target.value as WorkProfile)}
              disabled={mutation.isPending}
            >
              {workProfiles.map(({ kind, label }) => (
                <option key={kind} value={kind}>
                  {label}
                </option>
              ))}
            </NativeSelect>
          </label>
        </div>
        <details className="conversation-output-settings">
          <summary>Keep specific output files</summary>
          <label>
            Retained output paths
            <Textarea
              rows={3}
              aria-invalid={tooManyOutputs || undefined}
              aria-describedby="new-work-outputs-help"
              value={outputs}
              onChange={(e) => setOutputs(e.target.value)}
              placeholder={"outputs/report.md\noutputs/results.json"}
              disabled={mutation.isPending}
            />
          </label>
          <p id="new-work-outputs-help">
            One worker file per line, up to 32. Ask the agent to create these
            files; each run saves a separate copy for review.
          </p>
          {tooManyOutputs && (
            <p className="text-sm text-destructive" role="alert">
              You selected {outputPaths.length} output files. Keep at most 32
              paths before creating the thread.
            </p>
          )}
        </details>
        <QueryErrorNotice query={workers} retrying={workers.isFetching} />
        {mutation.isError && <ErrorNotice error={mutation.error} />}
        <div className="mt-3 flex justify-end">
          <Button disabled={!canSend}>
            {mutation.isPending ? "Creating…" : "Create thread"}
          </Button>
        </div>
      </Form>
    </section>
  );
}

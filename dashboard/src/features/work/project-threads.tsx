import { TooltipButton } from "@/shared/tooltip-button";
import {
  isPersonalBuild,
  useBuildSpaces,
} from "@/features/build/use-build-spaces";
import { BuildLink } from "@/features/build/space-navigation";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  CornerDownRight,
  FolderGit2,
  ChartNoAxesCombined,
  Monitor,
  MessagesSquare,
  PanelsTopLeft,
  PencilRuler,
  Pin,
  PinOff,
  Plus,
  Search,
  ArrowUpRight,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useUserSession } from "@/features/auth/session";
import { endpoint, type DesignThread } from "@/features/design-room/room-sync";
import { threadRows } from "@/features/design-room/thread-rows";
import { useFeatures } from "@/features/delivery/feature-api";
import { reviewActivity, reviewRoute } from "@/features/delivery/feature-queue";
import { memberOptions } from "./responsibility";
import {
  hubRows,
  groupRows,
  orderRows,
  sectionID,
  visibleRows,
  threadStage,
  type HubRow as Row,
} from "./hub-model";
import { GroupPicker, HubHeading, SharedEntry } from "./hub-sections";
import { workspaceOptions } from "@/features/workspaces/api";
import {
  ErrorNotice,
  QueryErrorNotice,
  useRequestKey,
} from "@/shared/components";
import { date, label } from "@/shared/format";
import { request } from "@/shared/http";
import { privateContentOptions } from "@/shared/private-content";
import { workOptions } from "./api";
import { usePersonalWork } from "./personal-work";
import { threadContext } from "./thread-context";
import { useThreadBoard, useThreadTitles } from "./thread-titles";
import { conversationTitle } from "./conversation-title";
import { stages, workStatus } from "./stages";
import {
  ThreadListControls,
  ThreadRowTooltip,
  ThreadStatusFilter,
} from "./thread-panel";
import { workProfiles } from "./profiles";
import "./project-threads.css";

type DesignActions = {
  threads: DesignThread[];
  generation?: number;
  busy: boolean;
  deleteAction: ReactNode;
  archiveDisabled: (id: string) => boolean;
  onArchive: (thread: DesignThread) => Promise<void>;
  error?: unknown;
  onNew: () => void;
};
type Props = {
  project: string;
  active: string;
  compact?: boolean;
  full?: boolean;
  hideButton?: ReactNode;
  onSelect?: () => void;
  design?: DesignActions;
};
type Index = { items: DesignThread[]; main_generation?: number };
type Preferences = { pins: string[] };
export const designDraftKey = (id: string, generation = 0) =>
  id ? "design:" + id : "design:main/" + generation;
const defaults = { stage: "all", term: "", limit: 20, workspace: "" };

export function Conversations({ project }: { project: string }) {
  return (
    <section
      className="project-conversations"
      aria-labelledby="conversation-index-title"
    >
      <ProjectThreadList project={project} active="" full />
    </section>
  );
}

function usePins(project: string, identity: string) {
  const client = useQueryClient();
  const path =
    "/projects/" + encodeURIComponent(project) + "/conversation-preferences";
  const queryKey = ["project", project, "conversation-preferences", identity];
  const query = useQuery({
    ...privateContentOptions,
    queryKey,
    queryFn: ({ signal }) => request<Preferences>(path, undefined, signal),
  });
  const toggle = useMutation({
    mutationFn: (change: { key: string; pinned: boolean }) =>
      request<Preferences>(path, change),
    onSuccess: async (result) => {
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, result);
    },
  });
  return { query, toggle, keys: new Set(query.data?.pins || []) };
}

export function ProjectThreadList({
  project,
  active,
  compact = false,
  full = false,
  hideButton,
  onSelect,
  design,
}: Props) {
  const session = useUserSession();
  const identity =
    session.status === "authenticated" ? session.user.id : session.status;
  const personal = usePersonalWork();
  const {
    drafts,
    threadFilters: filters,
    setThreadFilters: setFilters,
    threadOrder,
    folded,
    setFolded,
  } = personal;
  const { term, workspace, stage, limit } = filters;
  const byFeature = personal.byFeature;
  const features = useFeatures(project);
  const roster = useQuery(memberOptions(project));
  const { board, cards } = useThreadBoard(project);
  const badges = useSyncExternalStore(drafts.subscribe, drafts.badges);
  const navigate = useNavigate();
  const key = useRequestKey();
  const query = useQuery(workOptions(project));
  const workers = useQuery(workspaceOptions(project));
  const spaces = useBuildSpaces(project);
  const named = spaces.isError ? [] : (spaces.data ?? []);
  const spaceByWork = new Map(
    named.flatMap((s) => s.work_ids.map((id) => [id, s] as const)),
  );
  const index = useQuery({
    ...privateContentOptions,
    queryKey: ["project", project, "my-design-threads", identity],
    enabled: !design,
    queryFn: ({ signal }) =>
      request<Index>(endpoint(project) + "/threads", undefined, signal),
    refetchInterval: 15000,
  });
  const pins = usePins(project, identity);
  const create = useMutation({
    mutationFn: async () => {
      const payload = { title: "", fork_revision: 0 };
      return {
        origin: location.href,
        thread: await request<DesignThread>(endpoint(project) + "/threads", {
          ...payload,
          id: key(payload),
        }),
      };
    },
    onSuccess: ({ origin, thread }) => {
      if (location.href !== origin) return;
      setFilters(defaults);
      onSelect?.();
      void navigate({
        to: "/projects/$projectId/$section",
        params: { projectId: project, section: "design" },
        search: { view: "conversation", thread: thread.id },
      });
    },
  });
  const designRows =
    design?.threads ??
    (index.data?.items?.length
      ? index.data.items.filter((t) => t.id)
      : undefined);
  const generation = design?.generation ?? index.data?.main_generation;
  const order = threadOrder.current;
  const items = useMemo(() => {
    // The two polls can straddle a handoff. Respect the more recent access
    // projection before resolving any private titles, drafts or controls.
    const mine = (query.data ?? [])
      .map((work) => {
        const latest = cards.get(work.id)?.work;
        return latest &&
          Date.parse(latest.updated_at) > Date.parse(work.updated_at)
          ? latest
          : work;
      })
      .filter(
        (item) =>
          (!item.chat_access || item.chat_access === "owner") &&
          (!!item.workspace_id || !!item.specification_path),
      );
    const added = mine
      .filter((i) => !order.has(i.id))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    for (const item of added) order.set(item.id, order.size);
    return mine.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  }, [query.data, order, cards]);
  const { contexts, workspaceNames } = useMemo(() => {
    const inventory = new Map((workers.data ?? []).map((w) => [w.id, w]));
    const workspaceNames = new Map<string, string>();
    const contexts = items.map((item) => {
      const id = item.workspace_id;
      const context = threadContext(
        item,
        inventory.get(id),
        cards.get(item.id)?.number,
      );
      workspaceNames.set(id, context.workspace);
      return context;
    });
    const counts = new Map<string, number>();
    for (const name of workspaceNames.values())
      counts.set(name, (counts.get(name) ?? 0) + 1);
    for (const [id, name] of workspaceNames)
      if (counts.get(name)! > 1)
        workspaceNames.set(id, name + " #" + id.slice(-7));
    return { contexts, workspaceNames };
  }, [items, workers.data, cards]);

  const needle = term.trim().toLocaleLowerCase();
  const stagesMatch = (row: Row, stage: string) =>
    stage === "archived"
      ? row.stage === "archived"
      : row.stage !== "archived" &&
        (stage === "all" ||
          stage === row.stage ||
          (stage === "attention" && !!row.action) ||
          (stage === "drafts" && row.draft) ||
          (stage === "pinned" && pins.keys.has(row.key)));
  const privateRows: Row[] = items.map((item, i) => ({
    ...contexts[i],
    owner: cards.get(item.id)?.owner,
    key: "work:" + item.id,
    workspaceId: item.workspace_id,
    workspace: workspaceNames.get(item.workspace_id)!,
    title: "",
    draft: badges.has(item.id),
    item,
    stage: threadStage(item),
  }));
  if (designRows)
    for (const archived of [false, true])
      for (const { thread, parent, depth } of threadRows(
        designRows,
        archived,
      )) {
        privateRows.push({
          key: "design:" + thread.id,
          title: thread.title,
          workspace: "Design",
          workspaceId: "design",
          thread,
          parent,
          depth,
          stage: thread.archived ? "archived" : "design",
          draft: badges.has(designDraftKey(thread.id, generation)),
        });
      }
  const rows = hubRows(
    privateRows,
    features.data?.items || [],
    cards,
    roster.data?.user_id ?? (session.status === "local" ? "" : undefined),
    full,
    byFeature,
  );
  const scoped = rows.filter(
    (r) =>
      !workspace ||
      r.workspaceId === workspace ||
      (r.item && workspace === "space/" + spaceByWork.get(r.item.id)?.id),
  );
  const eligible = orderRows(
    scoped.filter((row) => stagesMatch(row, stage)),
    pins.keys,
    byFeature,
  );
  const candidates = needle
    ? eligible
    : visibleRows(eligible, limit, pins.keys, active, byFeature);
  const titles = useThreadTitles(
    project,
    candidates.flatMap((r) => (r.item ? [r.item] : [])),
    cards,
  );
  const matches = eligible.filter((row) => {
    const item = row.item;
    if (item) row.title = titles.titles.get(item.id) || conversationTitle(item);
    return (
      !needle ||
      [
        row.title,
        row.workspaceId,
        item && spaceByWork.get(item.id)?.name,
        row.action,
        row.feature?.title,
        ...(row.feature?.services ?? []),
        ...(row.feature?.test_services ?? []),
        ...(row.feature?.contracts ?? []),
        row.sharedTask?.work.state,
        row.workspace,
        row.key,
        row.agent,
        row.task,
        row.owner,
        row.parent,
        item?.kind,
        item?.specification_path,
        item?.state,
        workProfiles.find((p) => p.kind === item?.kind)?.label,
      ].some((value) => value?.toLocaleLowerCase().includes(needle))
    );
  });
  const shown = needle
    ? visibleRows(matches, limit, pins.keys, active, byFeature)
    : candidates;
  const groups = groupRows(matches, shown, pins.keys, byFeature);
  const options = [
    ...stages,
    { id: "attention", label: "Needs attention" },
    { id: "design", label: "Design" },
    { id: "drafts", label: "Unsent drafts" },
    { id: "pinned", label: "Pinned" },
    { id: "archived", label: "Archived" },
  ].map((option) => {
    const count = scoped.filter((row) => stagesMatch(row, option.id)).length;
    const name =
      option.id === "all"
        ? full
          ? "All activity"
          : "All threads"
        : option.label;
    return { id: option.id, label: name + " (" + count + ")" };
  });
  if (design && !items.length && (stage === "all" || stage === "archived")) {
    options.splice(
      0,
      options.length,
      { id: "all", label: "Active threads" },
      { id: "archived", label: "Archived threads" },
      ...options.filter((o) => o.id === "drafts" || o.id === "pinned"),
    );
  }
  const filter = (change: Partial<typeof defaults>) =>
    setFilters((old) => ({ ...old, ...change, limit: 20 }));
  const list = useRef<HTMLDivElement>(null);
  const [archiving, setArchiving] = useState("");
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const currentRow = shown.find((row) => row.key === active);
  const currentGroup =
    currentRow && sectionID(currentRow, pins.keys, byFeature);
  useEffect(() => {
    if (currentGroup)
      setFolded((old) => {
        if (!old.has(currentGroup)) return old;
        const next = new Set(old);
        next.delete(currentGroup);
        return next;
      });
  }, [active, currentGroup, setFolded]);
  useEffect(() => {
    if (!full)
      list.current
        ?.querySelector<HTMLElement>(".is-selected")
        ?.scrollIntoView({ block: "nearest" });
  }, [active, compact, currentGroup, full]);
  function openWork(id: string) {
    onSelect?.();
    void navigate({
      to: "/projects/$projectId/$section",
      params: { projectId: project, section: "work" },
      search: {
        work: id,
        view: isPersonalBuild(
          items.find((i) => i.id === id),
          spaceByWork.has(id),
        )
          ? "conversation"
          : undefined,
      },
    });
  }
  function renderRow(row: Row) {
    if (row.sharedFeature || row.sharedTask)
      return (
        <SharedEntry
          key={row.key}
          row={row}
          project={project}
          byFeature={byFeature}
        />
      );
    const {
      key,
      title,
      item,
      thread,
      workspace,
      agent,
      task,
      parent,
      depth,
      draft,
    } = row;
    const space = item && spaceByWork.get(item.id);
    const current = key === active;
    const pinned = pins.keys.has(key);
    const Icon = thread?.feature_id
      ? MessagesSquare
      : thread
        ? parent
          ? CornerDownRight
          : PencilRuler
        : item?.kind === "desktop"
          ? Monitor
          : item?.kind === "data-science"
            ? ChartNoAxesCombined
            : FolderGit2;
    const kind =
      item?.kind === "software"
        ? "Web"
        : item?.kind === "data-science"
          ? "Research"
          : label(item?.kind || "Design");
    const card = item && cards.get(item.id);
    const status =
      item?.state === "blocked"
        ? "Waiting for capacity"
        : item
          ? card?.work
            ? reviewActivity({ ...card, work: item }, row.feature)
            : label(workStatus(item.state))
          : thread?.feature_id
            ? "Private feature chat"
            : parent
              ? "Fork of " + parent
              : "Design";
    const details = [
      item && kind,
      status,
      row.action,
      row.feature?.title,
      draft && "Unsent draft",
      agent,
      task,
      item && workspace,
      space?.name,
      row.owner,
      item && date(item.updated_at),
    ]
      .filter(Boolean)
      .join(". ");
    const contents = (
      <>
        <span className="thread-type-icon" aria-hidden>
          <Icon size={15} />
        </span>
        <span className="thread-list-content">
          <span className="conversation-work-name">{title}</span>
          <span className="thread-facts">
            {draft && <span className="thread-draft">Draft</span>}
            {space && (
              <span className="thread-space">
                <PanelsTopLeft size={13} aria-hidden />
                <span className="truncate">{space.name}</span>
              </span>
            )}
            {task && <span>{task}</span>}
            {item && <span className="truncate">{workspace}</span>}
            {agent && <span className="truncate">{agent}</span>}
            {row.owner && <span className="truncate">{row.owner}</span>}
            {thread?.feature_id && <span>Private feature chat</span>}
            {row.feature && !byFeature && row.feature.title !== title && (
              <span className="truncate thread-feature-title">
                {row.feature.title}
              </span>
            )}
            {parent && <span className="truncate">Fork of {parent}</span>}
          </span>
        </span>
        {item && (
          <span className="thread-progress">
            <span
              className="thread-state"
              data-stage={row.stage}
              data-state={workStatus(item.state)}
              aria-hidden
            />
            <span>
              {row.action &&
              (!full || item.state !== "awaiting_review" || !card)
                ? row.action
                : status}
            </span>
            <time dateTime={item.updated_at} title={date(item.updated_at)}>
              {new Date(item.updated_at).toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
              })}
            </time>
          </span>
        )}
      </>
    );
    const common = {
      className:
        "conversation-work-item " +
        (compact ? "" : "thread-row ") +
        (current ? "is-selected" : ""),
      title: compact ? undefined : [title, details].join(" · "),
      "aria-label": compact ? title : undefined,
      "aria-description": compact
        ? details
        : item
          ? [kind, !full && !pinned && workspace].filter(Boolean).join(". ")
          : status,
      "aria-current": current ? ("page" as const) : undefined,
    };
    const children = compact ? (
      <span className="thread-type-icon" aria-hidden>
        <Icon size={16} />
        {item && <span className="thread-state" data-stage={row.stage} />}
      </span>
    ) : (
      contents
    );
    const entry = thread ? (
      <Link
        {...common}
        to="/projects/$projectId/$section"
        params={{ projectId: project, section: "design" }}
        search={{ view: "conversation", thread: thread.id || undefined }}
        resetScroll={false}
        activeOptions={{ exact: true, explicitUndefined: true }}
        onClick={(ev) => {
          if (!ev.ctrlKey && !ev.metaKey && !ev.shiftKey && !ev.altKey)
            onSelect?.();
        }}
      >
        {children}
      </Link>
    ) : (
      <Button
        variant="ghost"
        {...common}
        size={compact ? "icon-lg" : "default"}
        className={
          compact
            ? common.className
            : common.className +
              " h-auto shrink justify-start whitespace-normal font-normal"
        }
        type="button"
        aria-pressed={current}
        onClick={() => openWork(item!.id)}
      >
        {children}
      </Button>
    );
    if (compact)
      return (
        <ThreadRowTooltip
          key={key}
          details={contents}
          description={title + ". " + details}
        >
          {entry}
        </ThreadRowTooltip>
      );
    return (
      <div
        key={key}
        className="project-thread-row"
        data-action={!!row.action}
        style={
          depth && !needle && !pinned
            ? { paddingInlineStart: Math.min(depth, 3) * 10 }
            : undefined
        }
      >
        {entry}
        {full && card && item?.state === "awaiting_review" && row.action && (
          <Link
            to="/projects/$projectId/$section"
            params={{ projectId: project, section: "work" }}
            search={reviewRoute({ ...card, work: item })}
            className="hub-action"
            aria-label={row.action + " for " + title}
          >
            {row.action} <ArrowUpRight size={14} />
          </Link>
        )}
        {pins.query.isSuccess && Array.isArray(pins.query.data?.pins) && (
          <TooltipButton
            variant="ghost"
            size="icon-sm"
            className="thread-pin"
            aria-label={`${pinned ? "Unpin" : "Pin"} thread ${title}${row.task ? " · " + row.task : ""}`}
            aria-pressed={pinned}
            disabled={pins.toggle.isPending}
            onClick={() => pins.toggle.mutate({ key, pinned: !pinned })}
          >
            {pinned ? <PinOff /> : <Pin />}
          </TooltipButton>
        )}
        {thread?.id && design && (
          <TooltipButton
            variant="ghost"
            size="icon-sm"
            className="thread-archive-action"
            disabled={!!archiving || design.archiveDisabled(thread.id)}
            aria-label={(thread.archived ? "Restore " : "Archive ") + title}
            onClick={async (event) => {
              const row = event.currentTarget.parentElement;
              const fallback =
                row?.nextElementSibling?.querySelector("a") ??
                row?.previousElementSibling?.querySelector("a") ??
                filterTrigger.current;
              setArchiving(key);
              try {
                await design.onArchive(thread);
              } finally {
                setArchiving("");
              }
              requestAnimationFrame(() => {
                if (document.activeElement === document.body)
                  (row?.isConnected
                    ? row.querySelector("a")
                    : fallback
                  )?.focus();
              });
            }}
          >
            {thread.archived ? <ArchiveRestore /> : <Archive />}
          </TooltipButton>
        )}
      </div>
    );
  }
  const more = shown.length < matches.length && (
    <Button
      variant="ghost"
      aria-label="Show more threads"
      size={compact ? "icon" : "sm"}
      onClick={() => setFilters((old) => ({ ...old, limit: old.limit + 20 }))}
    >
      <ChevronDown />
      {!compact && "Show more threads"}
    </Button>
  );
  if (compact)
    return (
      <>
        {shown.map(renderRow)}
        {more}
      </>
    );
  const searchProps = {
    type: design ? "search" : "text",
    value: term,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
      filter({ term: e.target.value }),
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Enter")
        list.current
          ?.querySelector<HTMLElement>(".conversation-work-item")
          ?.focus();
    },
  };
  const filtersActive = !!(term || workspace || stage !== "all");
  const Root = design ? "nav" : "aside";
  return (
    <Root
      aria-label={design ? "Conversation threads" : "Threads"}
      className="conversation-worklist project-thread-list"
    >
      {full ? (
        <header className="conversation-index-heading">
          <h1 id="conversation-index-title">Conversations</h1>
          <div className="conversation-create">
            <Button
              variant="outline"
              aria-label="New design thread"
              disabled={create.isPending}
              onClick={() => create.mutate()}
            >
              <PencilRuler />
              New design
            </Button>
            <Button
              variant="outline"
              aria-label="New agent thread"
              onClick={() => openWork("")}
            >
              <Plus />
              New agent
            </Button>
            <BuildLink project={project} />
          </div>
        </header>
      ) : (
        <>
          <Link
            className="conversation-home-link"
            to="/projects/$projectId/$section"
            params={{ projectId: project, section: "conversations" }}
            onClick={onSelect}
          >
            <MessagesSquare size={15} />
            My conversations
          </Link>
          <ThreadListControls
            onNew={() => (design ? design.onNew() : openWork(""))}
            disabled={design?.busy}
            hideButton={hideButton}
            searchProps={searchProps}
          />
        </>
      )}
      {full && <GroupPicker />}
      <div className="conversation-index-filters">
        {full && (
          <label className="conversation-search">
            <Search size={14} />
            <Input
              aria-label="Search threads"
              placeholder="Search threads or features…"
              aria-description="Search by title, task, service, workspace or agent."
              className="pl-8"
              {...searchProps}
            />
          </label>
        )}
        <ThreadStatusFilter
          ref={filterTrigger}
          options={options}
          value={stage}
          onChange={(stage) => filter({ stage })}
        />
        {(full || workspace || named.length > 0 || workspaceNames.size > 1) && (
          <NativeSelect
            value={workspace}
            onChange={(e) => filter({ workspace: e.target.value })}
            aria-label="Filter by workspace"
          >
            <option value="">All workspaces</option>
            <option value="design">Design</option>
            {named.length > 0 && (
              <optgroup label="Workspaces">
                {named.map((space) => (
                  <option key={space.id} value={"space/" + space.id}>
                    {space.name}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Workers">
              {[...workspaceNames].map(([id, name]) => (
                <option value={id} key={id}>
                  {name}
                </option>
              ))}
            </optgroup>
          </NativeSelect>
        )}
        {filtersActive && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setFilters(defaults)}
          >
            Clear filters
          </Button>
        )}
      </div>
      <div className="conversation-work-items" ref={list}>
        <QueryErrorNotice query={query} retrying={query.isFetching} />
        {!design && (
          <QueryErrorNotice query={index} retrying={index.isFetching} />
        )}
        {full && (features.isError || board.isError || roster.isError) && (
          <p role="status" className="conversation-muted">
            Some assignments and feature details are unavailable.{" "}
            <Button
              variant="link"
              size="sm"
              onClick={() => {
                if (features.isError) void features.refetch();
                if (board.isError) void board.refetch();
                if (roster.isError) void roster.refetch();
              }}
            >
              Retry
            </Button>
          </p>
        )}
        {!!design?.error && <ErrorNotice error={design.error} />}
        {create.error && <ErrorNotice error={create.error} />}
        {pins.toggle.error && <ErrorNotice error={pins.toggle.error} />}
        {pins.query.isError && (
          <p className="conversation-muted">
            Pins unavailable.{" "}
            <Button
              variant="link"
              size="sm"
              onClick={() => void pins.query.refetch()}
            >
              Retry
            </Button>
          </p>
        )}
        {needle && !!titles.pending && (
          <p role="status" className="conversation-muted">
            Searching thread titles…{" "}
            {candidates.filter((r) => r.item).length - titles.pending} of{" "}
            {candidates.filter((r) => r.item).length} checked.
          </p>
        )}
        {!!titles.failed && (
          <div role="status" className="conversation-muted">
            <p>
              Could not load the first message for {titles.failed}{" "}
              {titles.failed === 1 ? "thread" : "threads"}.{" "}
              {needle
                ? "Search results may be incomplete."
                : "You can still open the conversation from the list."}
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void titles.retry()}
              disabled={titles.retrying || !!titles.pending}
            >
              Retry titles
            </Button>
          </div>
        )}
        {full &&
          byFeature &&
          !filtersActive &&
          features.isSuccess &&
          !query.isPending &&
          !index.isPending &&
          !matches.some((row) => row.feature) && (
            <p className="mb-4 text-sm text-muted-foreground">
              {features.data.items.length
                ? "Open a project feature to start your private chat."
                : "Plan a feature to bring related tasks and service changes together."}{" "}
              <Link
                className="font-medium text-foreground underline underline-offset-4"
                to="/projects/$projectId/$section"
                params={{ projectId: project, section: "team" }}
                search={{
                  feature: features.data.items.length ? undefined : "new",
                }}
              >
                {features.data.items.length ? "Browse features" : "New feature"}
              </Link>
            </p>
          )}
        {groups.map(([id, { rows: group, stats }]) => {
          const closed = folded.has(id) && !needle;
          return (
            <section
              key={id}
              className="conversation-cluster"
              data-section={id.startsWith("feature:") ? "feature" : id}
            >
              <HubHeading
                id={id}
                project={project}
                group={group}
                stats={stats}
                closed={closed}
                full={full}
                searching={!!needle}
                toggle={() =>
                  setFolded((old) => {
                    const next = new Set(old);
                    if (closed) next.delete(id);
                    else next.add(id);
                    return next;
                  })
                }
              />
              {!closed && group.map(renderRow)}
            </section>
          );
        })}
        {matches.length > 0 && (filtersActive || more) && (
          <div className="thread-list-count">
            <p role="status" className="conversation-muted">
              Showing {shown.length} of {matches.length}{" "}
              {needle && titles.failed ? "available " : ""}
              {needle
                ? matches.length === 1
                  ? "match"
                  : "matches"
                : full && matches.some((r) => r.sharedFeature || r.sharedTask)
                  ? matches.length === 1
                    ? "item"
                    : "items"
                  : matches.length === 1
                    ? "thread"
                    : "threads"}
              {needle && titles.pending ? " so far" : ""}
            </p>
            {more}
          </div>
        )}
        {!matches.length && !titles.pending && (
          <p className="conversation-muted" role="status">
            {query.isPending || (!design && index.isPending)
              ? "Loading conversations…"
              : stage === "archived" && !term
                ? "No archived threads"
                : filtersActive
                  ? design
                    ? "No matching threads"
                    : "No threads match these filters."
                  : "Your conversations and their runs will appear here."}
          </p>
        )}
      </div>
      {design && shown.some((row) => row.key === active) && design.deleteAction}
    </Root>
  );
}

import { AgentHandoff } from "./agent-handoff";
import { AddThread } from "./add-thread";
import { isPersonalBuild, useBuildSpaces } from "./use-build-spaces";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import {
  Archive,
  ArrowLeft,
  ArrowUpRight,
  Forward,
  ChevronRight,
  Files,
  FilePenLine,
  MessagesSquare,
  FolderKanban,
  PanelsTopLeft,
  Search,
} from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { QueryErrorNotice } from "@/shared/components";
import type { Project } from "@/shared/types";
import { date } from "@/shared/format";
import { useFeatures, type Feature } from "@/features/delivery/feature-api";
import { WorkspaceFeatureLink } from "@/features/delivery/feature-detail";
import { updatedAgo } from "@/features/delivery/feature-queue";
import {
  canContinueWork,
  workOptions,
  type WorkItem,
} from "@/features/work/api";
import { memberOptions } from "@/features/work/responsibility";
import {
  isEmptyThread,
  threadContext,
  outputsOnlyFor,
} from "@/features/work/thread-context";
import { useThreadBoard, useThreadTitles } from "@/features/work/thread-titles";
import { workStage } from "@/features/work/stages";
import { workspaceOptions } from "@/features/workspaces/api";
import type { BuildSpace } from "./api";
import { RenameWorkspace } from "./rename-workspace";
import { profileName, workspaceProfile } from "@/features/work/profiles";
import { compareThreads, spaceItems, threadState } from "./space-navigation";
import { StartBuild } from "./start-build";
import "./build-page.css";

const pageSize = 8;

function ListSearch({
  label,
  term,
  onChange,
}: {
  label: string;
  term: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="relative min-w-0">
      <Search
        aria-hidden
        size={14}
        className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        type="search"
        className="pl-8"
        aria-label={label}
        placeholder={label}
        value={term}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

function ThreadList({
  project,
  tasks,
  features,
  addThread,
  spaceId,
  spaces,
}: {
  addThread?: React.ReactNode;
  spaceId?: string;
  spaces?: BuildSpace[];
  project: string;
  tasks: WorkItem[];
  features: Feature[];
}) {
  const { board, cards } = useThreadBoard(project);
  const workers = useQuery(workspaceOptions(project));
  const [filter, setFilter] = useState<"all" | "active" | "archived">("all");
  const [term, setTerm] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const needle = term.trim().toLocaleLowerCase();
  const landing = spaces !== undefined;
  const byTask = new Map(
    spaces?.flatMap((s) => s.work_ids.map((id) => [id, s] as const)),
  );
  // The work list and board may straddle a handoff. Check both before
  // looking up a private conversation title.
  const owned = board.isPending
    ? []
    : tasks.filter(
        (item) =>
          item.project_id === project &&
          isPersonalBuild(item, !landing || byTask.has(item.id)) &&
          !outputsOnlyFor(cards.get(item.id)?.work),
      );
  const [handoff, setHandoff] = useState<string>();
  const source =
    board.isSuccess &&
    owned.find(
      (item) =>
        item.id === handoff &&
        item.specification_path &&
        item.latest_attempt_id,
    );
  const archivedCount = owned.filter((item) => item.archived).length;
  const selected = archivedCount ? filter : "all";
  const filters = [
    { value: "all", label: "All" },
    { value: "active", label: "Active" },
    { value: "archived", label: `Archived (${archivedCount})` },
  ] as const;
  const eligible =
    selected === "all"
      ? owned
      : owned.filter((item) => !!item.archived === (selected === "archived"));
  // A search needs titles beyond the first page. Otherwise leave private
  // instructions untouched until the user reveals those rows.
  const candidates = (needle ? eligible : eligible.slice(0, limit)).map(
    (item) =>
      item.specification_path == null
        ? { ...item, specification_path: "" }
        : item,
  );
  const titles = useThreadTitles(project, candidates, cards);
  const linked = new Map(
    features.flatMap((f) => (f.work_ids || []).map((id) => [id, f] as const)),
  );
  const inventory = new Map(workers.data?.map((w) => [w.id, w]));
  const matches = candidates
    .map((item) => {
      const context = threadContext(
        item,
        inventory.get(item.workspace_id),
        cards.get(item.id)?.number,
      );
      return {
        item,
        context,
        title: titles.titles.get(item.id)?.trim() || "Untitled conversation",
        feature: linked.get(item.id),
        space: byTask.get(item.id),
      };
    })
    .filter(
      ({ item, context, title, feature, space }) =>
        !needle ||
        [
          title,
          context.task,
          context.workspace,
          context.agent,
          item.id,
          item.workspace_id,
          profileName(item),
          space?.id,
          space?.name,
          item.archived ? "Archived" : "",
          threadState(item),
          feature?.title,
          ...(feature?.services || []),
        ].some((value) => value?.toLocaleLowerCase().includes(needle)),
    );
  const total = needle ? matches.length : eligible.length;
  const search = (
    <ListSearch
      label={landing ? "Find a workspace or thread" : "Find an agent"}
      term={term}
      onChange={(value) => {
        setTerm(value);
        setLimit(pageSize);
      }}
    />
  );
  const groups = new Map<BuildSpace | undefined, typeof matches>();
  for (const row of matches.slice(0, limit)) {
    const rows = groups.get(row.space) ?? [];
    rows.push(row);
    groups.set(row.space, rows);
  }
  // Keep empty workspaces reachable even before the first agent has run.
  if (spaces && selected !== "archived") {
    const occupied = new Set(owned.map((item) => byTask.get(item.id)));
    for (const space of spaces) {
      if (
        !occupied.has(space) &&
        [space.name, space.id].some((value) =>
          value.toLocaleLowerCase().includes(needle),
        )
      )
        groups.set(space, []);
    }
  }
  function renderThread({
    item,
    title,
    context,
    feature,
  }: (typeof matches)[number]) {
    const params = { projectId: project, section: "work" };
    const editor =
      item.file_space === "worktree" &&
      workspaceProfile(item) !== "data-science";
    return (
      <div className="build-agent" key={item.id}>
        <Link
          className="build-agent-title"
          to="/projects/$projectId/$section"
          params={params}
          search={{
            work: item.id,
            view: isEmptyThread(item) ? "conversation" : "workspace",
          }}
        >
          <span className="build-space-title">{title}</span>
          <span className="build-reference">{context.task}</span>
          {item.archived && (
            <span className="build-archived">
              <Archive size={13} aria-hidden />
              Archived
            </span>
          )}
          <span className="build-meta">
            {landing && <span>{context.workspace}</span>}
            <span>{context.agent}</span>
            <span>{profileName(item)}</span>
          </span>
        </Link>
        <div className="build-activity">
          <span className="build-status">
            {!item.archived && (
              <span
                className="thread-state"
                data-stage={
                  item.state === "in_progress"
                    ? "queued"
                    : workStage(item.state)
                }
              />
            )}
            {threadState(item)}
          </span>
          {landing && item.updated_at && (
            <time dateTime={item.updated_at} title={date(item.updated_at)}>
              {updatedAgo(item.updated_at)}
            </time>
          )}
        </div>
        <div className="build-agent-links">
          {spaceId &&
            board.isSuccess &&
            item.latest_attempt_id &&
            item.specification_path && (
              <TooltipButton
                variant="ghost"
                size="sm"
                aria-label={`Hand off context from ${context.task}`}
                onClick={() => setHandoff(item.id)}
              >
                <Forward aria-hidden /> Hand off
              </TooltipButton>
            )}
          {item.state === "awaiting_review" && (
            <Button
              asChild
              variant="outline"
              size="sm"
              className="build-review"
            >
              <Link
                aria-label={`Review ${title} · ${context.task}`}
                to="/projects/$projectId/$section"
                params={params}
                search={{
                  work: item.id,
                  view: item.file_space === "worktree" ? "review" : "files",
                }}
              >
                Review
              </Link>
            </Button>
          )}
          {feature && (
            <TooltipButton
              asChild
              variant="ghost"
              size="icon"
              aria-label={`Feature ${feature.title}`}
            >
              <Link
                to="/projects/$projectId/$section"
                params={{ projectId: project, section: "team" }}
                search={{ feature: feature.id }}
              >
                <FolderKanban aria-hidden />
              </Link>
            </TooltipButton>
          )}
          <TooltipButton
            asChild
            variant="ghost"
            size="icon"
            aria-label={`Chat with ${title} · ${context.task}`}
          >
            <Link
              to="/projects/$projectId/$section"
              params={params}
              search={{ work: item.id, view: "conversation" }}
            >
              <MessagesSquare aria-hidden />
            </Link>
          </TooltipButton>
          {item.latest_attempt_id && (
            <TooltipButton
              asChild
              variant="ghost"
              size="icon"
              aria-label={`${editor ? "Editor" : "Files"} for ${title} · ${context.task}`}
            >
              <Link
                to="/projects/$projectId/$section"
                params={params}
                search={{ work: item.id, view: "files" }}
              >
                {editor ? <FilePenLine aria-hidden /> : <Files aria-hidden />}
              </Link>
            </TooltipButton>
          )}
        </div>
      </div>
    );
  }
  return (
    <section
      className={landing ? "build-list build-directory" : "build-list"}
      aria-label={landing ? "Threads" : "Workspace agents"}
    >
      <header>
        {!landing && <h2 className="mr-auto">Agents</h2>}
        {(landing || owned.length > 5 || term) && search}
        {addThread}
        {archivedCount > 0 && (
          <div
            role="group"
            aria-label="Filter threads"
            className="build-filters"
          >
            {filters.map(({ value, label }) => (
              <Button
                key={value}
                size="sm"
                variant={selected === value ? "secondary" : "ghost"}
                aria-pressed={selected === value}
                onClick={() => {
                  setFilter(value);
                  setLimit(pageSize);
                }}
              >
                {label}
              </Button>
            ))}
          </div>
        )}
      </header>
      {spaceId && source && (
        <AgentHandoff
          key={source.id + ":" + source.latest_attempt_id}
          source={source}
          reference={
            threadContext(source, undefined, cards.get(source.id)?.number).task
          }
          space={spaceId}
          targets={owned.filter(
            (t) =>
              t.id !== source.id &&
              !t.archived &&
              (isEmptyThread(t) || canContinueWork(t)),
          )}
          cards={cards}
          close={() => setHandoff(undefined)}
        />
      )}
      <QueryErrorNotice query={board} />
      {titles.failed > 0 && (
        <Button
          size="sm"
          variant="ghost"
          disabled={titles.retrying}
          onClick={() => void titles.retry()}
        >
          Retry titles
        </Button>
      )}
      {board.isPending ? (
        <p role="status">Loading threads…</p>
      ) : needle && titles.pending > 0 ? (
        <p role="status">Searching conversations…</p>
      ) : needle && titles.failed > 0 ? (
        <p role="status">Some conversation titles couldn’t be searched.</p>
      ) : needle && !total && !groups.size ? (
        <p role="status">
          {landing
            ? "No matching workspaces or threads."
            : "No matching threads."}
        </p>
      ) : (
        !eligible.length &&
        !groups.size && (
          <p role="status">
            {archivedCount
              ? "No active threads. Select Archived to see earlier work."
              : landing
                ? "No threads yet."
                : "No agents in this workspace. Add an agent to start."}
          </p>
        )
      )}
      {Array.from(groups, ([space, rows]) => (
        <div
          className={landing ? "build-space-group" : undefined}
          key={space?.id ?? ""}
        >
          {space ? (
            <Link
              className="build-space-link"
              to="/projects/$projectId/$section"
              params={{ projectId: project, section: "build" }}
              search={{ space: space.id }}
            >
              <PanelsTopLeft size={16} aria-hidden />
              <span className="build-space-title">{space.name}</span>
              <ChevronRight size={15} aria-hidden />
            </Link>
          ) : (
            landing && (
              <span className="build-standalone">
                <MessagesSquare size={16} aria-hidden /> Standalone chats
              </span>
            )
          )}
          {rows.map(renderThread)}
        </div>
      ))}
      {total > limit && (
        <Button
          className="mt-2"
          size="sm"
          variant="ghost"
          onClick={() => setLimit(limit + pageSize)}
        >
          Show more ({limit} of {total})
        </Button>
      )}
    </section>
  );
}

function FeatureTarget({
  project,
  feature,
  spaces,
}: {
  project: Project;
  feature: Feature;
  spaces: BuildSpace[];
}) {
  const [selected, setSelected] = useState(
    spaces.find((s) => s.work_ids.some((id) => feature.work_ids.includes(id)))
      ?.id || "",
  );
  const space = spaces.find((s) => s.id === selected);
  return (
    <>
      <div className="build-feature-brief">
        <Link
          to="/projects/$projectId/$section"
          params={{ projectId: project.id, section: "team" }}
          search={{ feature: feature.id }}
        >
          Brief {feature.brief} <ArrowUpRight size={14} />
        </Link>
        <p>{feature.example}</p>
        {!!feature.services?.length && (
          <p className="build-meta">
            Edit scope · {feature.services.join(", ")}
          </p>
        )}
      </div>
      {spaces.length > 0 && (
        <label className="build-destination">
          Workspace
          <NativeSelect
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
          >
            <option value="">New workspace</option>
            {spaces.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </NativeSelect>
        </label>
      )}
      {selected && !space ? (
        <p role="alert">Choose an available workspace.</p>
      ) : (
        <StartBuild
          key={selected}
          project={project}
          space={space}
          feature={feature}
        />
      )}
    </>
  );
}

export default function BuildPage({ project }: { project: Project }) {
  const id = project.id;
  const route = useSearch({ strict: false });
  const spaces = useBuildSpaces(id);
  const work = useQuery(workOptions(id));
  const features = useFeatures(id);
  const roster = useQuery(memberOptions(id));
  const space = spaces.data?.find((s) => s.id === route.space);
  const feature = features.data?.items.find((f) => f.id === route.feature);
  const map = new Map(work.data?.map((item) => [item.id, item]));
  const params = { projectId: id, section: "build" };
  const detail = !!(route.space || route.feature);
  const loading =
    spaces.isPending ||
    (route.feature && (features.isPending || roster.isPending));
  const unavailable = !!(
    (route.space && !space) ||
    (route.feature && !feature)
  );
  const addThread = spaces.data && work.data && !feature && (
    <AddThread
      key={space?.id || "all"}
      project={id}
      space={space}
      spaces={spaces.data}
      items={work.data}
    />
  );
  const canBuild =
    !feature ||
    (roster.data &&
      (roster.data.can_manage || roster.data.user_id === feature.owner) &&
      ["draft", "building", "changes_requested"].includes(feature.stage));
  return (
    <div className="build-page">
      {detail && (
        <Link
          className="build-back"
          to="/projects/$projectId/$section"
          params={params}
        >
          <ArrowLeft size={14} /> All workspaces
        </Link>
      )}
      <div className="build-title-row">
        <h1>{feature?.title || space?.name || "Workspaces"}</h1>
        {!detail && <div className="build-promotion">{addThread}</div>}
        {space && !route.feature && (
          <RenameWorkspace key={space.id} project={id} space={space} />
        )}
        {space &&
          !route.feature &&
          spaceItems(space, map).some(
            (item) =>
              item.kind === "software" &&
              item.latest_attempt_id &&
              item.file_space !== "worker" &&
              !features.data?.items.some((f) => f.work_ids.includes(item.id)),
          ) && (
            <WorkspaceFeatureLink
              key={"link-" + space.id}
              project={project}
              workIds={space.work_ids}
            />
          )}
      </div>
      <QueryErrorNotice query={spaces} />
      <QueryErrorNotice query={work} />
      <QueryErrorNotice query={features} />
      {route.feature && <QueryErrorNotice query={roster} />}
      {loading ? (
        <p role="status">Loading workspaces…</p>
      ) : unavailable ? (
        <p role="alert">
          This workspace or feature is unavailable in this project.
        </p>
      ) : !canBuild ? (
        <p role="alert">
          Only the feature owner or an administrator can add work to an open
          feature with room for another task.
        </p>
      ) : feature ? (
        <FeatureTarget
          key={feature.id}
          project={project}
          feature={feature}
          spaces={spaces.data ?? []}
        />
      ) : (
        spaces.data && (
          <>
            {!space && <StartBuild project={project} />}
            {work.isPending ? (
              <p role="status" className="mt-4 text-sm text-muted-foreground">
                {space ? "Loading agents…" : "Loading threads…"}
              </p>
            ) : (
              work.data && (
                <ThreadList
                  key={space ? `space:${space.id}` : `project:${id}`}
                  project={id}
                  spaceId={space?.id}
                  spaces={space ? undefined : spaces.data}
                  tasks={(space ? spaceItems(space, map) : work.data).toSorted(
                    compareThreads,
                  )}
                  addThread={space && addThread}
                  features={features.data?.items || []}
                />
              )
            )}
            {space && <StartBuild project={project} space={space} />}
          </>
        )
      )}
    </div>
  );
}

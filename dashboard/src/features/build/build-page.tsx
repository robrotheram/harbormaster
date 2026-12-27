import { AddThread } from "./add-thread";
import { isPersonalBuild, useBuildSpaces } from "./use-build-spaces";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import {
  Archive,
  ArrowLeft,
  ArrowUpRight,
  ChevronRight,
  Files,
  FilePenLine,
  MessagesSquare,
  FolderKanban,
  PanelsTopLeft,
  Pencil,
  Search,
} from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  ErrorNotice,
  Form,
  Modal,
  QueryErrorNotice,
} from "@/shared/components";
import type { Project } from "@/shared/types";
import { date } from "@/shared/format";
import { useFeatures, type Feature } from "@/features/delivery/feature-api";
import { PromoteWorkspace } from "@/features/delivery/feature-detail";
import { updatedAgo } from "@/features/delivery/feature-queue";
import { workOptions, type WorkItem } from "@/features/work/api";
import { memberOptions } from "@/features/work/responsibility";
import {
  isEmptyThread,
  threadContext,
  outputsOnlyFor,
} from "@/features/work/thread-context";
import { useThreadBoard, useThreadTitles } from "@/features/work/thread-titles";
import { workStage } from "@/features/work/stages";
import { workspaceOptions } from "@/features/workspaces/api";
import { buildSpacesKey, renameSpace, type BuildSpace } from "./api";
import { recentSpaces, spaceItems, threadState } from "./space-navigation";
import { StartBuild } from "./start-build";
import "./build-page.css";

const pageSize = 8;

function Rename({ project, space }: { project: string; space: BuildSpace }) {
  const [name, setName] = useState(space.name);
  const [editing, setEditing] = useState(false);
  const client = useQueryClient();
  const change = useMutation({
    mutationFn: () => renameSpace(project, space.id, name.trim()),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: buildSpacesKey(project) });
      setEditing(false);
    },
  });
  const valid = !!name.trim() && Array.from(name.trim()).length <= 100;
  return (
    <>
      <TooltipButton
        size="icon"
        variant="ghost"
        aria-label={`Rename workspace ${space.name}`}
        onClick={() => {
          change.reset();
          setName(space.name);
          setEditing(true);
        }}
      >
        <Pencil aria-hidden />
      </TooltipButton>
      {editing && (
        <Modal
          title="Rename workspace"
          closeDisabled={change.isPending}
          onClose={() => setEditing(false)}
        >
          <Form
            onSubmit={() => {
              if (valid && !change.isPending) change.mutate();
            }}
          >
            <label>
              Private workspace name
              <Input
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={change.isPending}
              />
            </label>
            {Array.from(name.trim()).length > 100 && (
              <p role="status">Use up to 100 characters.</p>
            )}
            {change.error && <ErrorNotice error={change.error} />}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditing(false)}
                disabled={change.isPending}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={!valid || change.isPending}>
                Save name
              </Button>
            </div>
          </Form>
        </Modal>
      )}
    </>
  );
}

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
        className="absolute left-2 top-2.5 text-muted-foreground"
      />
      <Input
        type="search"
        className="h-8 pl-7"
        aria-label={label}
        placeholder={label}
        value={term}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

function RecentSpaces({
  project,
  matches,
  searching,
}: {
  project: string;
  matches: ReturnType<typeof recentSpaces>;
  searching: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded || searching ? matches : matches.slice(0, pageSize);
  return (
    <section className="build-list build-spaces" aria-label="Your workspaces">
      <header>
        <h2>Your workspaces</h2>
      </header>
      {shown.map(({ space, updated, running, review, tasks }) => (
        <Link
          key={space.id}
          className="build-space-link"
          to="/projects/$projectId/$section"
          params={{ projectId: project, section: "build" }}
          search={{ space: space.id }}
        >
          <PanelsTopLeft size={17} />
          <span className="build-space-title">{space.name}</span>
          <span className="build-meta">
            {review > 0 && (
              <span className="build-live">
                <span className="thread-state" data-stage="review" />
                {review} awaiting review
              </span>
            )}
            {running > 0 && (
              <span className="build-live">
                <span className="thread-state" data-stage="running" />
                {running} running
              </span>
            )}
            <span>
              {tasks.length} {tasks.length === 1 ? "agent" : "agents"}
            </span>
            {updated && (
              <time dateTime={updated} title={date(updated)}>
                {updatedAgo(updated)}
              </time>
            )}
          </span>
          <ChevronRight size={15} />
        </Link>
      ))}
      {matches.length > pageSize && !searching && (
        <Button
          size="sm"
          variant="ghost"
          className="mt-2"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded
            ? "Show fewer workspaces"
            : `Show all ${matches.length} workspaces`}
        </Button>
      )}
    </section>
  );
}

function ThreadList({
  project,
  tasks,
  features,
  addThread,
  spaces,
}: {
  addThread?: React.ReactNode;
  spaces?: BuildSpace[];
  project: string;
  tasks: WorkItem[];
  features: Feature[];
}) {
  const { board, cards } = useThreadBoard(project);
  const workers = useQuery(workspaceOptions(project));
  const [archiveFilter, setArchiveFilter] = useState<boolean>();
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
  const workspaceMatches = recentSpaces(
    spaces ?? [],
    new Map(owned.map((item) => [item.id, item])),
  ).filter(({ space }) =>
    [space.name, space.id].some((s) => s.toLocaleLowerCase().includes(needle)),
  );
  const archivedCount = owned.filter((item) => item.archived).length;
  const archived =
    archivedCount > 0 &&
    (archiveFilter ?? (landing && archivedCount === owned.length));
  const eligible = needle
    ? owned
    : owned.filter((item) => !!item.archived === archived);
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
  const threads = (
    <section
      className="build-list"
      aria-label={landing ? "Threads" : "Workspace agents"}
    >
      <header>
        <h2 className="mr-auto">{landing ? "Threads" : "Agents"}</h2>
        {!landing && (owned.length > 5 || term) && search}
        {addThread}
        {!needle && archivedCount > 0 && (
          <Button
            size="sm"
            variant={archived ? "secondary" : "ghost"}
            aria-pressed={archived}
            onClick={() => {
              setArchiveFilter(!archived);
              setLimit(pageSize);
            }}
          >
            <Archive aria-hidden />
            Archived ({archivedCount})
          </Button>
        )}
      </header>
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
      ) : needle && !total ? (
        <p role="status">
          {landing && !workspaceMatches.length
            ? "No matching workspaces or threads."
            : "No matching threads."}
        </p>
      ) : (
        !eligible.length && (
          <p role="status">
            {archivedCount
              ? "No active threads. Select Archived to see earlier work."
              : landing
                ? "No threads yet."
                : "No agents in this workspace. Add an agent to start."}
          </p>
        )
      )}
      {matches
        .slice(0, limit)
        .map(({ item, title, context, feature, space }) => {
          const params = { projectId: project, section: "work" };
          const editor =
            item.file_space === "worktree" && item.kind !== "data-science";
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
                <span className="build-meta">
                  {context.task} · {context.workspace} · {context.agent}
                  {space && (
                    <span className="build-live">
                      <PanelsTopLeft size={13} aria-hidden />
                      {space.name}
                    </span>
                  )}
                  {item.archived && (
                    <span className="build-archived">
                      <Archive size={13} aria-hidden />
                      Archived
                    </span>
                  )}
                  {landing && item.updated_at && (
                    <time
                      dateTime={item.updated_at}
                      title={date(item.updated_at)}
                    >
                      {updatedAgo(item.updated_at)}
                    </time>
                  )}
                </span>
              </Link>
              <span className="build-status">
                <span
                  className="thread-state"
                  data-stage={
                    item.state === "in_progress"
                      ? "queued"
                      : workStage(item.state)
                  }
                />
                {threadState(item)}
              </span>
              <div className="build-agent-links">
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
                      {editor ? (
                        <FilePenLine aria-hidden />
                      ) : (
                        <Files aria-hidden />
                      )}
                    </Link>
                  </TooltipButton>
                )}
                {item.state === "awaiting_review" && (
                  <Button asChild variant="outline" size="sm">
                    <Link
                      aria-label={`Review ${title} · ${context.task}`}
                      to="/projects/$projectId/$section"
                      params={params}
                      search={{
                        work: item.id,
                        view:
                          item.file_space === "worktree" ? "review" : "files",
                      }}
                    >
                      Review
                    </Link>
                  </Button>
                )}
              </div>
            </div>
          );
        })}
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
  if (!landing) return threads;
  return (
    <div className="build-directory">
      {search}
      <div className="build-columns">
        {threads}
        {workspaceMatches.length > 0 && (
          <RecentSpaces
            project={project}
            matches={workspaceMatches}
            searching={!!needle}
          />
        )}
      </div>
    </div>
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
          <Rename key={space.id} project={id} space={space} />
        )}
        {space && !route.feature && (
          <div className="build-promotion">
            <PromoteWorkspace project={project} workIds={space.work_ids} />
          </div>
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
      ) : (
        !!spaces.data && (
          <>
            {space && !feature && (
              <>
                {work.isPending ? (
                  <p role="status">Loading agents…</p>
                ) : (
                  <ThreadList
                    key={space.id}
                    project={id}
                    tasks={spaceItems(space, map)}
                    addThread={addThread}
                    features={features.data?.items || []}
                  />
                )}
                <p className="build-add-agent">
                  New agents get a separate checkout.
                </p>
              </>
            )}
            {feature ? (
              <FeatureTarget
                key={feature.id}
                project={project}
                feature={feature}
                spaces={spaces.data ?? []}
              />
            ) : (
              <StartBuild
                key={space?.id || "new"}
                project={project}
                space={space}
              />
            )}
            {!detail && work.isPending && (
              <p role="status" className="mt-4 text-sm text-muted-foreground">
                Loading threads…
              </p>
            )}
            {!detail && work.data && (
              <ThreadList
                key={id}
                project={id}
                tasks={work.data.toSorted((a, b) =>
                  b.updated_at.localeCompare(a.updated_at),
                )}
                features={features.data?.items || []}
                spaces={spaces.data}
              />
            )}
          </>
        )
      )}
    </div>
  );
}

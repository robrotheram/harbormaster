import { type ReactNode, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  ChartNoAxesCombined,
  ChevronDown,
  ChevronRight,
  CodeXml,
  MessagesSquare,
  Monitor,
  Bot,
  Plus,
  RefreshCw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { sessionIdentity, useUserSession } from "@/features/auth/session";
import { RenameWorkspace } from "@/features/build/rename-workspace";
import { BuildLink, threadState } from "@/features/build/space-navigation";
import { updatedAgo } from "@/features/delivery/feature-queue";
import { ProjectInvitations } from "@/features/projects/members";
import { ConversationsCard } from "./conversations";
import { profileLabel, workReference } from "./work-labels";
import { workFinished } from "@/features/work/stages";
import { Empty, QueryErrorNotice, State } from "@/shared/components";
import { date } from "@/shared/format";
import { useMediaQuery } from "@/shared/use-media-query";
import { privateContentOptions } from "@/shared/private-content";
import { TooltipButton } from "@/shared/tooltip-button";
import type { Project } from "@/shared/types";
import { TodayCard } from "./today-card";
import { todayApi, type PersonalItem } from "./api";

function StartBuilding({ projects }: { projects: Project[] }) {
  if (!projects.length) return null;
  if (projects.length === 1) return <BuildLink project={projects[0].id} />;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button>
          <Plus aria-hidden className="max-[360px]:hidden" /> Start building{" "}
          <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64 max-w-[90vw]">
        <DropdownMenuLabel>Choose a project</DropdownMenuLabel>
        {projects.map((p) => (
          <DropdownMenuItem key={p.id} asChild>
            <Link
              to="/projects/$projectId/$section"
              params={{ projectId: p.id, section: "build" }}
            >
              <span className="wrap-anywhere">{p.name}</span>
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const rowStyle =
  "group -mx-3 flex min-h-[76px] items-center gap-3 rounded px-3 py-3 hover:bg-muted/60 focus-visible:bg-muted/60";

function WorkRow({ item, project }: { item: PersonalItem; project: string }) {
  const { profile, target } = item;
  const Icon =
    profile === "software"
      ? CodeXml
      : profile === "desktop"
        ? Monitor
        : profile === "data-science"
          ? ChartNoAxesCombined
          : MessagesSquare;
  const kind = profileLabel(profile);
  const reference = workReference(item, project);
  const workspace =
    item.space_name !== "New workspace" ? item.space_name : undefined;
  const title = item.title || workspace || reference;
  const context = [
    title !== reference && reference,
    workspace && workspace !== title ? workspace : kind,
  ]
    .filter(Boolean)
    .join(" / ");
  return (
    <li>
      <Link
        className={rowStyle}
        to="/projects/$projectId/$section"
        params={{
          projectId: item.project_id,
          section: target === "task" ? "team" : "work",
        }}
        search={{ work: item.id, view: target === "task" ? undefined : target }}
      >
        <span className="hidden size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground sm:flex">
          <Icon aria-hidden size={18} />
        </span>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1.5">
          <div className="min-w-0 flex-[1_1_14rem]">
            <span
              className="block truncate font-medium group-hover:underline"
              title={title}
            >
              {title}
            </span>
            <span className="mt-1 block truncate text-[13px] text-muted-foreground">
              {context}
            </span>
          </div>
          <State
            value={
              item.state === "awaiting_review" ? item.state : threadState(item)
            }
          />
          <time
            className="text-xs text-muted-foreground sm:w-16 sm:text-right"
            dateTime={item.updated_at}
            title={date(item.updated_at)}
          >
            {updatedAgo(item.updated_at)}
          </time>
        </div>
        <ChevronRight
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
      </Link>
    </li>
  );
}

function MyWork({
  items,
  names,
}: {
  items: PersonalItem[];
  names: Map<string, string>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [done, setDone] = useState<boolean>();
  const open = items.filter((item) => !workFinished(item.state));
  const finished = items.filter((item) => workFinished(item.state));
  const showDone = !!finished.length && (done ?? !open.length);
  const visible = showDone ? finished : open;
  return (
    <TodayCard
      title="My work"
      count={finished.length ? undefined : open.length}
      controls={
        !!finished.length && (
          <div className="-mr-1 flex flex-wrap gap-1">
            {[false, true].map((value) => (
              <Button
                key={String(value)}
                variant={showDone === value ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={showDone === value}
                onClick={() => {
                  setDone(value);
                  setExpanded(false);
                }}
              >
                {value ? "Done" : "Open"}{" "}
                {value ? finished.length : open.length}
              </Button>
            ))}
          </div>
        )
      }
    >
      {!visible.length ? (
        <p className="py-5 text-muted-foreground">
          No {showDone ? "completed" : "open"} work.
        </p>
      ) : (
        <ul className="divide-y">
          {visible.slice(0, expanded ? undefined : 5).map((item) => (
            <WorkRow
              key={item.id}
              item={item}
              project={names.get(item.project_id) ?? item.project_id}
            />
          ))}
        </ul>
      )}
      {visible.length > 5 && (
        <Button
          variant="ghost"
          size="sm"
          className="my-2"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Show less" : `Show all ${visible.length} items`}
        </Button>
      )}
    </TodayCard>
  );
}

function MyWorkspaces({
  items,
  names,
  onRenamed,
}: {
  items: PersonalItem[];
  names: Map<string, string>;
  onRenamed: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  // Workspace IDs are scoped to the project. Keep the most recent thread first.
  const groups = new Map<string, PersonalItem[]>();
  for (const item of items) {
    if (!item.space_id) continue;
    const key = item.project_id + "/" + item.space_id;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  if (!groups.size) return null;
  return (
    <TodayCard title="My workspaces" count={groups.size}>
      <ul className="divide-y">
        {Array.from(groups)
          .slice(0, expanded ? undefined : 5)
          .map(([key, threads]) => {
            const first = threads[0];
            const project = names.get(first.project_id) ?? first.project_id;
            const running = threads.filter((t) => t.state === "running").length;
            const name = first.space_name || "New workspace";
            const generic = name === "New workspace";
            const title =
              generic && threads.every((item) => item.profile === first.profile)
                ? profileLabel(first.profile) + " workspace"
                : name;
            const context = generic ? workReference(first, project) : project;
            return (
              <li key={key} className="flex items-center gap-3">
                <Link
                  className={rowStyle + " min-w-0 flex-1"}
                  to="/projects/$projectId/$section"
                  params={{ projectId: first.project_id, section: "build" }}
                  search={{ space: first.space_id }}
                >
                  <div className="min-w-0 flex-1">
                    <span
                      className="block truncate font-medium group-hover:underline"
                      title={title}
                    >
                      {title}
                    </span>
                    <span className="mt-1 block truncate text-[13px] text-muted-foreground">
                      {context}
                    </span>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1 text-xs">
                    <span className="flex items-center gap-1.5 text-muted-foreground">
                      <Bot aria-hidden size={15} />
                      {threads.length}{" "}
                      {threads.length === 1 ? "agent" : "agents"}
                    </span>
                    {!!running && (
                      <span className="text-blue-700 dark:text-blue-300">
                        {running} running
                      </span>
                    )}
                  </div>
                </Link>
                <RenameWorkspace
                  project={first.project_id}
                  label={generic ? "in " + context : title + " in " + context}
                  space={{ id: first.space_id!, name }}
                  onRenamed={onRenamed}
                />
              </li>
            );
          })}
      </ul>
      {groups.size > 5 && (
        <Button
          variant="ghost"
          size="sm"
          className="my-2"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Show less" : `Show all ${groups.size} workspaces`}
        </Button>
      )}
    </TodayCard>
  );
}

function ProjectLinks({
  projects,
  items,
}: {
  projects: Project[];
  items?: PersonalItem[];
}) {
  const open = new Map<string, number>();
  for (const item of items ?? []) {
    if (!workFinished(item.state))
      open.set(item.project_id, (open.get(item.project_id) ?? 0) + 1);
  }
  return (
    <TodayCard
      title="My projects"
      count={projects.length}
      controls={
        <Button className="-mr-2" size="sm" variant="ghost" asChild>
          <Link to="/projects" aria-label="Browse all projects">
            Browse <ChevronRight aria-hidden />
          </Link>
        </Button>
      }
    >
      <div className="divide-y">
        {projects.slice(0, 5).map((p) => (
          <Link
            key={p.id}
            to="/projects/$projectId/$section"
            params={{ projectId: p.id, section: "team" }}
            className={rowStyle}
          >
            <span
              aria-hidden
              className="project-tile rounded-md bg-muted font-semibold"
            >
              {p.name
                .trim()
                .split(/\s+/)
                .slice(0, 2)
                .map((word) => Array.from(word)[0])
                .join("")
                .toUpperCase()}
            </span>
            <h3
              className="min-w-0 flex-1 truncate font-medium group-hover:underline"
              title={p.name}
            >
              {p.name}
            </h3>
            {items && (
              <span className="shrink-0 text-xs text-muted-foreground">
                {open.get(p.id) ?? 0} open
              </span>
            )}
            <ChevronRight
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
          </Link>
        ))}
      </div>
    </TodayCard>
  );
}

export function Overview({
  projects,
  project,
  onFilter,
  filterDisabled,
  actionsFirst,
  refreshing,
  onRefresh,
  children,
}: {
  projects?: Project[];
  project?: Project;
  onFilter: (id: string) => void;
  filterDisabled: boolean;
  actionsFirst: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  children: ReactNode;
}) {
  const desktop = useMediaQuery("(min-width: 64rem)");
  const phone = useMediaQuery("(max-width: 39.99rem)");
  const identity = sessionIdentity(useUserSession());
  const work = useQuery({
    ...privateContentOptions,
    queryKey: ["today-work", identity],
    queryFn: ({ signal }) => todayApi.work(signal),
    retry: false,
    refetchInterval: 5000,
    refetchOnWindowFocus: "always",
  });
  const names = new Map(projects?.map((p) => [p.id, p.name]));
  const items = work.isError
    ? []
    : (work.data?.items ?? [])
        .filter((item) => !project || item.project_id === project.id)
        .toSorted(
          (a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at),
        );
  const design = (work.data?.design_threads ?? []).filter(
    (thread) => !project || thread.project_id === project.id,
  );
  const tasks = items.filter(
    (item) => item.target !== "conversation" || item.state !== "draft",
  );
  const recent = new Map<string, number>();
  for (const item of items)
    if (!recent.has(item.project_id)) recent.set(item.project_id, recent.size);
  const ranked = project
    ? [project]
    : (projects ?? []).toSorted(
        (a, b) =>
          (recent.get(a.id) ?? recent.size) - (recent.get(b.id) ?? recent.size),
      );
  const spaces = (
    <MyWorkspaces
      key={"spaces/" + (project?.id ?? "")}
      items={items}
      names={names}
      onRenamed={() => void work.refetch()}
    />
  );
  const hasSidebar = ranked.length > 0 || items.some((item) => item.space_id);
  return (
    <section className="min-w-0 w-full">
      <div className="page-title items-center">
        <div>
          <h1>Today</h1>
          <p>
            {new Date().toLocaleDateString(undefined, {
              weekday: phone ? "short" : "long",
              day: "numeric",
              month: phone ? "short" : "long",
            })}
          </p>
        </div>
        {projects && projects.length > 1 && (
          <NativeSelect
            aria-label="Filter Today by project"
            wrapperClassName="order-last w-full sm:order-none sm:ml-auto sm:w-48"
            className="truncate"
            size="sm"
            value={project?.id ?? ""}
            onChange={(e) => onFilter(e.target.value)}
            disabled={filterDisabled}
          >
            <option value="">All projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </NativeSelect>
        )}
        <div className="flex flex-wrap items-center gap-2 max-[360px]:gap-0">
          <TooltipButton
            aria-label="Refresh Today"
            variant="ghost"
            size="icon-lg"
            disabled={work.isFetching || refreshing}
            onClick={() => {
              onRefresh();
              void work.refetch();
            }}
          >
            <RefreshCw aria-hidden />
          </TooltipButton>
          <StartBuilding projects={ranked} />
        </div>
      </div>
      <ProjectInvitations />
      <div
        className={
          hasSidebar
            ? "mt-5 grid items-start gap-4 lg:grid-cols-[minmax(0,1.65fr)_minmax(19rem,1fr)] xl:gap-5"
            : "mt-5"
        }
      >
        <div className="min-w-0 space-y-4 xl:space-y-5">
          {actionsFirst && children}
          {!!ranked.length && work.isSuccess && (
            <ConversationsCard
              key={"chats/" + (project?.id ?? "")}
              projects={ranked}
              items={items}
              design={design}
              onPin={() => work.refetch()}
            />
          )}
          {work.isPending ? (
            <TodayCard title="My work">
              <p role="status" className="py-5">
                Loading your work…
              </p>
            </TodayCard>
          ) : work.isError ? (
            <QueryErrorNotice
              query={work}
              message="Your work, conversations and workspaces are unavailable."
            />
          ) : tasks.length ? (
            <MyWork
              key={"work/" + (project?.id ?? "")}
              items={tasks}
              names={names}
            />
          ) : !projects ? null : ranked.length ? (
            <TodayCard title="My work" count={0}>
              <p className="py-5 text-muted-foreground">
                Start building or pick a task from a project.
              </p>
            </TodayCard>
          ) : (
            <Empty
              title="Get started with a project"
              action={
                <Button asChild>
                  <Link to="/projects">Open Projects</Link>
                </Button>
              }
            >
              Create a project or import a plan.
            </Empty>
          )}
          {!desktop && spaces}
          {!actionsFirst && children}
        </div>
        <div className="min-w-0 space-y-4 xl:space-y-5 empty:hidden">
          {desktop && spaces}
          {!!ranked.length && (
            <ProjectLinks
              projects={ranked}
              items={work.isSuccess ? tasks : undefined}
            />
          )}
        </div>
      </div>
    </section>
  );
}

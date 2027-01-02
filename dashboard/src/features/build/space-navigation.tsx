import { accessBlocked } from "@/shared/query-policy";
import { TooltipButton } from "@/shared/tooltip-button";
import {
  isPersonalBuild,
  spaceForWork,
  useBuildSpaces,
} from "./use-build-spaces";

import { useState } from "react";
import { Link, useSearch } from "@tanstack/react-router";
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  PanelsTopLeft,
  Plus,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useQuery } from "@tanstack/react-query";
import { workOptions, type WorkItem } from "@/features/work/api";
import { useThreadBoard, useThreadTitles } from "@/features/work/thread-titles";
import { isEmptyThread, outputsOnlyFor } from "@/features/work/thread-context";
import { workStage, workStatus } from "@/features/work/stages";
import { label } from "@/shared/format";
import type { BuildSpace } from "./api";
import "./space-navigation.css";

export function BuildLink({ project }: { project: string }) {
  return (
    <Button asChild>
      <Link
        to="/projects/$projectId/$section"
        params={{ projectId: project, section: "build" }}
      >
        <Plus aria-hidden /> Start building
      </Link>
    </Button>
  );
}

export function threadState(item: Pick<WorkItem, "state">) {
  if (item.state === "in_progress") return "Ready to start";
  if (item.state === "blocked") return "Waiting for capacity";
  return label(workStatus(item.state));
}

// Keep the sidebar and overview in the same order, with archived threads last.
export function compareThreads(a: WorkItem, b: WorkItem) {
  if (!!a.archived !== !!b.archived) return a.archived ? 1 : -1;
  return b.updated_at.localeCompare(a.updated_at);
}

export function spaceItems(
  space: BuildSpace,
  work: ReadonlyMap<string, WorkItem>,
) {
  return space.work_ids.flatMap((id) => {
    const item = work.get(id);
    return item && !outputsOnlyFor(item) ? [item] : [];
  });
}

export function recentSpaces(
  spaces: BuildSpace[],
  work: ReadonlyMap<string, WorkItem>,
) {
  return spaces
    .map((space) => {
      const tasks = spaceItems(space, work).sort(compareThreads);
      const updated = tasks.reduce(
        (last, t) => (t.updated_at > last ? t.updated_at : last),
        "",
      );
      const running = tasks.filter((t) => t.state === "running").length;
      const review = tasks.filter(
        (t) => !t.archived && t.state === "awaiting_review",
      ).length;
      return { space, tasks, updated, running, review };
    })
    .sort((a, b) => b.updated.localeCompare(a.updated));
}

type NavigationProps = {
  project: string;
  active: boolean;
  close: () => void;
};

export function SpaceNavigation(props: NavigationProps) {
  const spaces = useBuildSpaces(props.project);
  // Preserve the last successful list across transient refresh failures only.
  if (!spaces.data || accessBlocked(spaces.error)) return null;
  return <WorkspaceTree {...props} spaces={spaces.data} />;
}
function WorkspaceTree({
  project,
  active,
  spaces,
  close,
}: NavigationProps & { spaces: BuildSpace[] }) {
  const route = useSearch({ strict: false });
  const current = active
    ? route.space || spaceForWork(spaces, route.work)?.id
    : undefined;
  const [expanded, setExpanded] = useState<{ at?: string; id: string }>();
  const open = expanded && expanded.at === current ? expanded.id : current;
  const work = useQuery(workOptions(project));
  if (accessBlocked(work.error)) return null;
  const items = new Map(work.data?.map((item) => [item.id, item]));
  const rows = recentSpaces(spaces, items);
  const grouped = new Set(spaces.flatMap((s) => s.work_ids));
  const standalone = [...items.values()]
    .filter((item) => isPersonalBuild(item) && !grouped.has(item.id))
    .sort(compareThreads);
  if (!rows.length && !standalone.length) return null;
  return (
    <div className="space-tree">
      {rows.map(({ space, tasks, running }) => {
        return (
          <div key={space.id}>
            <div
              className="space-tree-heading"
              data-active={space.id === current}
              data-current={
                space.id === current && (!route.work || open !== space.id)
              }
            >
              {tasks.length > 0 ? (
                <TooltipButton
                  variant="ghost"
                  size="icon-sm"
                  aria-expanded={open === space.id}
                  aria-label={"Agents in " + space.name}
                  onClick={() =>
                    setExpanded({
                      at: current,
                      id: open === space.id ? "" : space.id,
                    })
                  }
                >
                  {open === space.id ? (
                    <ChevronDown size={13} />
                  ) : (
                    <ChevronRight size={13} />
                  )}
                </TooltipButton>
              ) : (
                <PanelsTopLeft
                  aria-hidden
                  size={13}
                  className="justify-self-center"
                />
              )}
              <Link
                to="/projects/$projectId/$section"
                params={{ projectId: project, section: "build" }}
                search={{ space: space.id }}
                onClick={() => {
                  setExpanded({ at: space.id, id: space.id });
                  close();
                }}
                title={space.name}
              >
                <span className="truncate">{space.name}</span>
                {running > 0 && (
                  <span
                    className="space-tree-running"
                    aria-label={running + " running"}
                  >
                    {running}
                  </span>
                )}
              </Link>
            </div>
            {tasks.length > 0 && open === space.id && (
              <div className="space-tree-children">
                <AgentLinks
                  project={project}
                  items={tasks}
                  active={route.work}
                  spaceName={space.name}
                  close={close}
                />
              </div>
            )}
          </div>
        );
      })}
      {standalone.length > 0 && (
        <AgentLinks
          project={project}
          items={standalone}
          active={route.work}
          close={close}
        />
      )}
    </div>
  );
}
function AgentLinks({
  project,
  items,
  active,
  spaceName,
  close,
  menu,
}: {
  project: string;
  items: WorkItem[];
  active?: string;
  spaceName?: string;
  close?: () => void;
  menu?: boolean;
}) {
  const { board, cards } = useThreadBoard(project);
  const route = useSearch({ strict: false });
  // Keep the tool, but leave the previous agent's attempt and file behind.
  const view = items.some((item) => item.id === active)
    ? route.view === "files" ||
      route.view === "review" ||
      route.view === "workspace"
      ? route.view
      : "conversation"
    : "workspace";
  const owned = board.isPending
    ? []
    : items.filter((item) => !outputsOnlyFor(cards.get(item.id)?.work));
  const { titles } = useThreadTitles(project, owned, cards);
  return (
    <>
      {owned.map((item) => {
        const title = titles.get(item.id);
        const task = cards.get(item.id)?.number || item.id.slice(-7);
        const sameTitle = spaceName && title === spaceName;
        const state = item.archived ? "Archived" : threadState(item);
        const link = (
          <Link
            key={item.id}
            to="/projects/$projectId/$section"
            params={{ projectId: project, section: "work" }}
            search={{
              work: item.id,
              view: isEmptyThread(item) ? "conversation" : view,
            }}
            onClick={close}
            title={title + " · #" + task + " · " + state}
            data-current={active === item.id}
            aria-current={active === item.id ? "page" : undefined}
            aria-label={
              (sameTitle
                ? "Agent #" + task + " · " + title
                : title + " #" + task) +
              " · " +
              state
            }
          >
            {item.archived ? (
              <Archive size={13} aria-hidden />
            ) : (
              <span
                className="thread-state"
                data-stage={
                  item.state === "in_progress"
                    ? "queued"
                    : workStage(item.state)
                }
              />
            )}
            <span
              className={
                !menu && active === item.id
                  ? "line-clamp-2 wrap-anywhere"
                  : "truncate"
              }
            >
              {sameTitle ? "Agent #" + task : title}
            </span>
            {menu && (
              <span className="ml-auto flex items-center gap-1 shrink-0 text-xs text-muted-foreground">
                {active === item.id && (
                  <Check className="text-foreground" size={14} aria-hidden />
                )}
                #{task}
              </span>
            )}
          </Link>
        );
        return menu ? (
          <DropdownMenuItem key={item.id} asChild>
            {link}
          </DropdownMenuItem>
        ) : (
          link
        );
      })}
    </>
  );
}

export function SpaceBar({
  item,
  title,
  space,
}: {
  item: WorkItem;
  title?: string;
  space: BuildSpace;
}) {
  const project = item.project_id;
  const work = useQuery(workOptions(project));
  const params = { projectId: project, section: "build" };
  const tasks = spaceItems(
    space,
    new Map(work.data?.map((w) => [w.id, w])),
  ).filter((w) => !w.archived || w.id === item.id);
  const search = { space: space.id };
  const label = title === space.name ? "Workspace overview" : space.name;
  return (
    <nav className="space-bar" aria-label="Current workspace">
      <Link
        to="/projects/$projectId/$section"
        params={params}
        search={search}
        title={space.name}
        aria-label={
          title === space.name ? label + " · " + space.name : space.name
        }
      >
        <PanelsTopLeft size={14} />
        <span className="truncate">{label}</span>
      </Link>
      {tasks.length > 1 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              variant="ghost"
              aria-label={tasks.length + " agents · Switch agent"}
            >
              {tasks.length} agents <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-80 max-w-[90vw]">
            <AgentLinks project={project} items={tasks} active={item.id} menu />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <Button asChild variant="ghost" size="sm">
        <Link
          to="/projects/$projectId/$section"
          params={params}
          search={search}
          hash="add-agent"
        >
          <Plus />
          Add agent
        </Link>
      </Button>
    </nav>
  );
}

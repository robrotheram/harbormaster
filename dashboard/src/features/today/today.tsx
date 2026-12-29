import { useId, useLayoutEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import {
  ArrowUp,
  ArrowDown,
  GripVertical,
  ArrowRight,
  Files,
  GitPullRequest,
  MessagesSquare,
  Split,
} from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { APIError } from "@/shared/http";
import { sessionIdentity, useUserSession } from "@/features/auth/session";
import type { Project } from "@/shared/types";
import { TodayCard } from "./today-card";
import { Overview } from "./overview";
import { todayApi, type Action } from "./api";

const initialActions = 5;
const actionDestinations = {
  feature: [Split, "Open feature"],
  review: [GitPullRequest, "Open review"],
  files: [Files, "Open files"],
  thread: [MessagesSquare, "Open thread"],
} as const;

function ActionLink({ item }: { item: Action }) {
  const reference = item.number
    ? "#" + item.number
    : item.feature
      ? "Feature"
      : "Task";
  const [Icon, destination] =
    actionDestinations[item.feature ? "feature" : (item.view ?? "thread")];
  return (
    <Link
      to="/projects/$projectId/$section"
      params={{
        projectId: item.project_id,
        section: item.feature ? "team" : "work",
      }}
      search={
        item.feature
          ? { feature: item.feature }
          : { work: item.work, view: item.view }
      }
      className="group flex min-h-[76px] min-w-0 flex-1 items-center gap-3 py-3"
    >
      <span className="hidden size-9 shrink-0 items-center justify-center rounded-md bg-amber-500/10 text-amber-700 sm:flex dark:text-amber-400">
        <Icon aria-hidden size={18} />
      </span>
      <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="min-w-0 wrap-anywhere">
          <span className="block font-medium group-hover:underline">
            {item.title || item.action}
          </span>
          <span className="mt-1 block text-[13px] text-muted-foreground">
            {item.project} {reference}
            {item.title && " / " + item.action}
          </span>
        </span>
        <span className="inline-flex min-w-0 items-center gap-1.5 text-[13px] font-medium wrap-anywhere text-blue-700 group-hover:underline dark:text-blue-300">
          {destination}
          <ArrowRight aria-hidden className="size-4 shrink-0" />
        </span>
      </span>
    </Link>
  );
}

type Drag = { id: string; to: number; offset: number; height: number };

// Measure once before any transforms. Each neighboring row shifts when the
// leading edge of the dragged ticket crosses its midpoint.
function measureDrag(list: HTMLOListElement, index: number, y: number) {
  const rows = Array.from(list.children) as HTMLElement[];
  const row = rows[index];
  const height = row.offsetHeight;
  const top = row.offsetTop;
  const thresholds = rows
    .filter((other) => other !== row)
    .map(
      (other) =>
        other.offsetTop +
        other.offsetHeight / 2 -
        (other.offsetTop > top ? height : 0),
    );
  return {
    height,
    top,
    thresholds,
    max: list.clientHeight - height,
    grab: y - list.getBoundingClientRect().top - top,
  };
}

function rowOffset(drag: Drag, from: number, index: number) {
  if (index === from) return drag.offset;
  if (index > from && index <= drag.to) return -drag.height;
  if (index < from && index >= drag.to) return drag.height;
  return 0;
}

export default function Today({
  projects,
  actionsEnabled,
  onRefresh,
}: {
  projects?: Project[];
  actionsEnabled: boolean;
  onRefresh: () => void;
}) {
  const client = useQueryClient();
  const key = ["today", sessionIdentity(useUserSession())] as const;
  const help = useId();
  const list = useRef<HTMLOListElement>(null);
  const [announcement, announce] = useState("");
  const [expanded, expand] = useState<string>();
  const [filter, setFilter] = useState("");
  const project = projects?.find((p) => p.id === filter);
  const [showAll, setShowAll] = useState(false);
  const [drag, setDrag] = useState<Drag>();
  const start = useRef<ReturnType<typeof measureDrag> | null>(null);
  const moved = useRef(false);
  const save = useMutation({
    gcTime: 0,
    mutationFn: todayApi.move,
    onMutate: () => client.cancelQueries({ queryKey: key }),
    onSuccess: async (data, move) => {
      await client.cancelQueries({ queryKey: key });
      if (!list.current) return;
      client.setQueryData(key, data);
      const visible = project
        ? data.items.filter((i) => i.project_id === project.id)
        : data.items;
      const pos = visible.findIndex((i) => i.id === move.id);
      if (pos >= initialActions) setShowAll(true);
      announce(`Moved to position ${pos + 1} of ${visible.length}`);
    },
    onError: () => client.invalidateQueries({ queryKey: key }),
  });
  // Restore focus only after the reordered grip is back in the DOM and enabled.
  useLayoutEffect(() => {
    if (!save.isSuccess) return;
    const grips = list.current?.querySelectorAll<HTMLElement>("[data-grip]");
    Array.from(grips ?? [])
      .find((grip) => grip.dataset.grip === save.variables.id)
      ?.focus();
  }, [save.isSuccess, save.data, save.variables]);
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => todayApi.read(signal),
    gcTime: 0,
    staleTime: 10000,
    retry: false,
    enabled: actionsEnabled && !save.isPending && !drag,
    refetchInterval: 60000,
  });
  // Keep the dropped order visible until the server confirms or rejects it.
  const ordered = [...(query.data?.items ?? [])];
  if (save.isPending) {
    const { id, before } = save.variables;
    const from = ordered.findIndex((item) => item.id === id);
    if (from >= 0) {
      const [item] = ordered.splice(from, 1);
      const to = ordered.findIndex((other) => other.id === before);
      ordered.splice(to < 0 ? ordered.length : to, 0, item);
    }
  }
  const items = project
    ? ordered.filter((item) => item.project_id === project.id)
    : ordered;
  const fromIndex = drag ? items.findIndex((x) => x.id === drag.id) : -1;
  function move(from: number, to: number) {
    if (
      save.isPending ||
      !query.data ||
      from === to ||
      to < 0 ||
      to >= items.length
    )
      return;
    // Insert beside the visible target in the full list so hidden actions
    // keep their relative order when moving within a single project.
    const target = ordered.indexOf(items[to]);
    if (to >= initialActions) setShowAll(true);
    save.mutate({
      id: items[from].id,
      revision: query.data.revision,
      before: ordered[target + (to > from ? 1 : 0)]?.id ?? null,
    });
  }
  const actions = (
    <TodayCard
      title="Needs attention"
      count={query.isSuccess ? items.length : undefined}
    >
      <p id={help} className="sr-only">
        Drag, use the arrow keys, or press for move buttons.
      </p>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {save.isError && (
        <p role="alert" className="my-3 text-sm">
          {save.error instanceof APIError && save.error.status === 409
            ? "The list changed. Check the current order and try again."
            : "Could not save the new order."}
        </p>
      )}
      {query.isError ? (
        <div role="alert" className="py-5">
          <p>Your actions are unavailable.</p>
          <Button
            variant="outline"
            className="mt-3"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
          >
            Retry actions
          </Button>
        </div>
      ) : query.isPending ? (
        <p role="status" className="py-5">
          Loading actions…
        </p>
      ) : !items.length ? (
        <p className="py-5 text-muted-foreground">
          No actions need your attention.
        </p>
      ) : (
        <ol
          aria-label="My actions"
          ref={list}
          aria-busy={save.isPending}
          className={drag ? "relative select-none" : "relative"}
        >
          {items
            .slice(0, showAll ? undefined : initialActions)
            .map((item, i) => {
              const open = expanded === item.id;
              const ref =
                item.project +
                " " +
                (item.number ? "#" + item.number : item.title || item.action);
              const lifted = drag?.id === item.id;
              return (
                <li
                  key={item.id}
                  className={cn(
                    "flex items-center justify-between gap-1 border-b last:border-0 sm:gap-3",
                    lifted &&
                      "relative z-10 -mx-2 bg-card px-2 shadow-md ring-1 ring-primary/50 sm:-mx-3 sm:px-3",
                    drag &&
                      !lifted &&
                      "motion-safe:transition-transform motion-safe:duration-150",
                  )}
                  style={
                    drag
                      ? {
                          transform: `translateY(${rowOffset(drag, fromIndex, i)}px)`,
                        }
                      : undefined
                  }
                >
                  <ActionLink item={item} />
                  {items.length > 1 && (
                    <div className="flex items-center gap-1">
                      {open && (
                        <>
                          <TooltipButton
                            size="icon-lg"
                            variant="outline"
                            aria-label={`Move ${ref} up`}
                            disabled={!i || save.isPending}
                            onClick={() => move(i, i - 1)}
                          >
                            <ArrowUp />
                          </TooltipButton>
                          <TooltipButton
                            size="icon-lg"
                            variant="outline"
                            aria-label={`Move ${ref} down`}
                            disabled={i === items.length - 1 || save.isPending}
                            onClick={() => move(i, i + 1)}
                          >
                            <ArrowDown />
                          </TooltipButton>
                        </>
                      )}
                      <TooltipButton
                        size="icon-lg"
                        variant="ghost"
                        data-grip={item.id}
                        aria-label={`Reorder ${ref}`}
                        aria-describedby={help}
                        aria-expanded={open}
                        disabled={save.isPending}
                        className="size-11 touch-none text-muted-foreground enabled:cursor-grab enabled:active:cursor-grabbing [&>svg]:size-5"
                        onClick={(e) => {
                          if (!e.detail || !moved.current)
                            expand(open ? undefined : item.id);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            start.current = null;
                            setDrag(undefined);
                            expand(undefined);
                          }
                          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                            e.preventDefault();
                            move(i, i + (e.key === "ArrowUp" ? -1 : 1));
                          }
                        }}
                        onPointerDown={(e) => {
                          if (!e.isPrimary || e.button !== 0) return;
                          e.currentTarget.setPointerCapture(e.pointerId);
                          start.current = measureDrag(
                            list.current!,
                            i,
                            e.clientY,
                          );
                          moved.current = false;
                        }}
                        onPointerMove={(e) => {
                          if (
                            start.current === null ||
                            !e.currentTarget.hasPointerCapture(e.pointerId)
                          )
                            return;
                          const { grab, max, height, top, thresholds } =
                            start.current;
                          const y =
                            e.clientY -
                            list.current!.getBoundingClientRect().top -
                            grab;
                          if (!moved.current && Math.abs(y - top) < 4) return;
                          moved.current = true;
                          const position = Math.max(0, Math.min(max, y));
                          const to = thresholds.filter(
                            (mid) => position > mid,
                          ).length;
                          setDrag({
                            id: item.id,
                            to,
                            height,
                            offset: position - top,
                          });
                        }}
                        onPointerUp={() => {
                          if (drag?.id === item.id) move(i, drag.to);
                          start.current = null;
                          setDrag(undefined);
                        }}
                        onLostPointerCapture={() => {
                          start.current = null;
                          setDrag(undefined);
                        }}
                      >
                        <GripVertical />
                      </TooltipButton>
                    </div>
                  )}
                </li>
              );
            })}
        </ol>
      )}
      {query.isSuccess && items.length > initialActions && (
        <Button
          className="my-2"
          variant="ghost"
          size="sm"
          aria-expanded={showAll}
          disabled={save.isPending || !!drag}
          onClick={() => setShowAll(!showAll)}
        >
          {showAll ? "Show less" : `Show all ${items.length} actions`}
        </Button>
      )}
    </TodayCard>
  );
  return (
    <Overview
      projects={projects}
      project={project}
      onFilter={(id) => {
        setFilter(id);
        setShowAll(false);
        expand(undefined);
      }}
      filterDisabled={save.isPending || !!drag}
      actionsFirst={query.isSuccess && items.length > 0}
      refreshing={query.isFetching || save.isPending || !!drag}
      onRefresh={() => {
        onRefresh();
        if (actionsEnabled) {
          save.reset();
          void query.refetch();
        }
      }}
    >
      {actionsEnabled && actions}
    </Overview>
  );
}

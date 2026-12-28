import { useId, useLayoutEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import {
  ArrowUp,
  ArrowDown,
  GripVertical,
  MonitorPlay,
  Search,
  Split,
  RefreshCw,
} from "lucide-react";
import { TooltipButton } from "@/shared/tooltip-button";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { APIError } from "@/shared/http";
import { sessionIdentity, useUserSession } from "@/features/auth/session";
import { todayApi, type Action } from "./api";

function ActionDetails({ item }: { item: Action }) {
  const Icon = item.feature ? Split : item.view ? MonitorPlay : Search;
  const reference = item.number
    ? "#" + item.number
    : item.feature
      ? "Feature"
      : "Task";
  return (
    <details className="min-w-0 flex-1">
      <summary className="flex list-none items-start gap-3 font-medium [&::-webkit-details-marker]:hidden">
        <Icon
          aria-hidden="true"
          size={18}
          className={`mt-0.5 shrink-0 ${item.feature ? "text-amber-600 dark:text-amber-400" : item.view ? "text-blue-600 dark:text-blue-400" : "text-emerald-600 dark:text-emerald-400"}`}
        />
        <span className="min-w-0 wrap-anywhere">
          <span className="hover:underline">
            {item.action}
            {item.title && " · " + item.title}
          </span>
          <span className="mt-1 block text-[13px] font-normal text-muted-foreground">
            {item.project} {reference}
          </span>
        </span>
      </summary>
      <Button asChild size="sm" variant="outline" className="mt-2 ml-[30px]">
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
        >
          {item.feature
            ? "Open feature"
            : item.view === "review"
              ? "Open review"
              : item.view === "files"
                ? "Open files"
                : "Open thread"}
        </Link>
      </Button>
    </details>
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

export default function Today() {
  const client = useQueryClient();
  const key = ["today", sessionIdentity(useUserSession())] as const;
  const help = useId();
  const list = useRef<HTMLOListElement>(null);
  const [announcement, announce] = useState("");
  const [expanded, expand] = useState<string>();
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
      const pos = data.items.findIndex((i) => i.id === move.id);
      announce(`Moved to position ${pos + 1} of ${data.items.length}`);
    },
    onError: () => client.invalidateQueries({ queryKey: key }),
  });
  // Restore focus only after the reordered grip is back in the DOM and enabled.
  useLayoutEffect(() => {
    if (!save.isSuccess) return;
    const pos = save.data.items.findIndex(
      (item) => item.id === save.variables.id,
    );
    list.current?.children[pos]
      ?.querySelector<HTMLElement>("[data-grip]")
      ?.focus();
  }, [save.isSuccess, save.data, save.variables]);
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => todayApi.read(signal),
    gcTime: 0,
    staleTime: 10000,
    retry: false,
    enabled: !save.isPending && !drag,
    refetchInterval: 60000,
  });
  // Keep the dropped order visible until the server confirms or rejects it.
  const items = [...(query.data?.items ?? [])];
  if (save.isPending) {
    const { id, before } = save.variables;
    const from = items.findIndex((item) => item.id === id);
    if (from >= 0) {
      const [item] = items.splice(from, 1);
      const to = items.findIndex((other) => other.id === before);
      items.splice(to < 0 ? items.length : to, 0, item);
    }
  }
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
    save.mutate({
      id: items[from].id,
      revision: query.data.revision,
      before: items[to + (to > from ? 1 : 0)]?.id ?? null,
    });
  }
  return (
    <section className="min-w-0 w-full">
      <div className="page-title border-b pb-3 mb-0">
        <div>
          <h1>Today</h1>
          <p>
            {new Date().toLocaleDateString(undefined, {
              weekday: "long",
              day: "numeric",
              month: "long",
            })}
          </p>
        </div>
        <TooltipButton
          aria-label="Refresh Today"
          variant="ghost"
          size="icon-lg"
          disabled={query.isFetching || save.isPending}
          onClick={() => {
            save.reset();
            void query.refetch();
          }}
        >
          <RefreshCw />
        </TooltipButton>
      </div>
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
          <p>Today is unavailable.</p>
          <Button variant="outline" className="mt-3" asChild>
            <Link to="/">Open Projects</Link>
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
          {items.map((item, i) => {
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
                  "flex items-start justify-between gap-1 border-b py-3.5 sm:gap-3",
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
                <ActionDetails item={item} />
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
                      data-grip=""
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
    </section>
  );
}

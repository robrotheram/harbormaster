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

export default function Today() {
  const client = useQueryClient();
  const key = ["today", sessionIdentity(useUserSession())] as const;
  const help = useId();
  const list = useRef<HTMLOListElement>(null);
  const [announcement, announce] = useState("");
  const [expanded, expand] = useState<string>();
  const [drag, setDrag] = useState<{ id: string; to: number }>();
  const start = useRef<number | null>(null);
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
  const items = query.data?.items ?? [];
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
    <section className="max-w-3xl">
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
          className={drag ? "select-none" : ""}
        >
          {items.map((item, i) => {
            const open = expanded === item.id;
            const ref =
              item.project +
              " " +
              (item.number ? "#" + item.number : item.title || item.action);
            const target = drag?.to === i && fromIndex !== i;
            return (
              <li
                key={item.id}
                className="flex items-start justify-between gap-1 border-b py-3.5 sm:gap-3"
                style={
                  target
                    ? {
                        boxShadow:
                          fromIndex > i
                            ? "inset 0 2px var(--primary)"
                            : "inset 0 -2px var(--primary)",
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
                        start.current = e.clientY;
                        moved.current = false;
                      }}
                      onPointerMove={(e) => {
                        if (
                          start.current === null ||
                          !e.currentTarget.hasPointerCapture(e.pointerId)
                        )
                          return;
                        if (
                          !moved.current &&
                          Math.abs(e.clientY - start.current) < 4
                        )
                          return;
                        moved.current = true;
                        const rows = Array.from(list.current!.children);
                        const to = rows.filter((row, j) => {
                          const rect = row.getBoundingClientRect();
                          return (
                            j !== i && e.clientY > rect.top + rect.height / 2
                          );
                        }).length;
                        setDrag({ id: item.id, to });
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

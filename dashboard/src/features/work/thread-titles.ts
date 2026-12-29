import { boardOptions, type BoardCard } from "@/features/delivery/board-api";
import { usePersonalWork } from "./personal-work";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { workApi, type WorkItem } from "./api";
import { privateContentOptions } from "@/shared/private-content";
import { conversationTitle } from "./conversation-title";

const batchSize = 4;

export function useThreadBoard(project: string) {
  const board = useQuery(boardOptions(project));
  const cards = useMemo(
    () => new Map(board.data?.items.map((card) => [card.id, card])),
    [board.data],
  );
  return { board, cards };
}

// Request text stays private and is discarded when these observers unmount.
// A digest identifies immutable content. Separate title keys prevent ordinary
// work-list invalidation from rereading every private file during a search.
export function useThreadTitles(
  project: string,
  items: WorkItem[],
  cards: ReadonlyMap<string, BoardCard>,
) {
  const { titles: cache } = usePersonalWork();
  const missing = items.filter(
    (item) =>
      (!item.chat_access || item.chat_access === "owner") &&
      !!item.specification_path &&
      !cards.get(item.id)?.title,
  );
  const result = useFirstMessageTitles(
    missing.map((item) => ({
      project,
      id: item.id,
      path: item.specification_path,
      version: item.latest_attempt_id ? "first" : item.specification_digest,
    })),
  );
  const titles = new Map<string, string>();
  for (const item of items) {
    const title = cards.get(item.id)?.title || result.get(project, item.id);
    if (title) titles.set(item.id, title);
  }
  useEffect(() => {
    for (const [id, title] of titles) cache.current.set(id, title);
  }, [titles, cache]);
  return {
    ...result,
    titles: new Map(
      items.map((item) => [
        item.id,
        titles.get(item.id) ??
          (item.chat_access && item.chat_access !== "owner"
            ? "Task outputs"
            : (cache.current.get(item.id) ?? conversationTitle(item))),
      ]),
    ),
  };
}

// Only request titles for authorized threads in the current view. A single
// queue bounds reads across projects as well as within each project.
export function useFirstMessageTitles(
  missing: { project: string; id: string; version: string; path?: string }[],
) {
  const scope = JSON.stringify(
    missing.map((item) => [item.project, item.id, item.version]),
  );
  const [batch, setBatch] = useState({ scope, count: batchSize });
  const count = batch.scope === scope ? batch.count : batchSize;
  const queries = useQueries({
    queries: missing.slice(0, count).map((item) => ({
      ...privateContentOptions,
      retry: false,
      queryKey: [
        "project",
        item.project,
        "thread-title",
        item.id,
        item.version,
      ],
      queryFn: ({ signal }) =>
        workApi.instruction(item.project, item.id, signal, "first"),
      staleTime: "static" as const,
      retryOnMount: false,
    })),
  });
  const waiting = queries.filter((query) => query.isPending).length;
  useEffect(() => {
    if (!waiting && count < missing.length)
      setBatch({ scope, count: count + batchSize });
  }, [waiting, count, missing.length, scope]);

  const mounted = useRef(true);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const failed = queries.filter((query) => query.isError);
  const titles = new Map<string, string>();
  queries.forEach(({ data }, i) => {
    if (!data) return;
    const { project, id, path } = missing[i];
    titles.set(
      project + "/" + id,
      conversationTitle({ id, specification_path: path ?? "" }, data),
    );
  });
  return {
    get: (project: string, id: string) => titles.get(project + "/" + id),
    pending: missing.length - queries.length + waiting,
    failed: failed.length,
    retrying,
    retry: async () => {
      if (retrying) return;
      setRetrying(true);
      for (
        let i = 0;
        i < failed.length && mounted.current && currentScope.current === scope;
        i += batchSize
      )
        await Promise.all(
          failed.slice(i, i + batchSize).map((query) => query.refetch()),
        );
      if (mounted.current) setRetrying(false);
    },
  };
}

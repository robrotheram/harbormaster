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
  const scope = JSON.stringify(
    missing.map((item) => [item.id, item.specification_digest]),
  );
  const [batch, setBatch] = useState({ scope, count: batchSize });
  const count = batch.scope === scope ? batch.count : batchSize;
  const queries = useQueries({
    queries: missing.slice(0, count).map((item) => ({
      ...privateContentOptions,
      retry: false,
      queryKey: [
        "project",
        project,
        "thread-title",
        item.id,
        item.latest_attempt_id ? "first" : item.specification_digest,
      ],
      queryFn: ({ signal }) =>
        workApi.instruction(project, item.id, signal, "first"),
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
    if (data) titles.set(missing[i].id, conversationTitle(missing[i], data));
  });
  for (const item of items) {
    const title = cards.get(item.id)?.title;
    if (title) titles.set(item.id, title);
  }
  useEffect(() => {
    for (const [id, title] of titles) cache.current.set(id, title);
  }, [titles, cache]);
  return {
    titles: new Map(
      items.map((item) => [
        item.id,
        titles.get(item.id) ??
          (item.chat_access && item.chat_access !== "owner"
            ? "Task outputs"
            : (cache.current.get(item.id) ?? conversationTitle(item))),
      ]),
    ),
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

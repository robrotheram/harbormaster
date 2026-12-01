import { useLayoutEffect, useMemo, useRef } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { GitGraph } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/shared/components";
import { privateContentOptions } from "@/shared/private-content";
import { request } from "@/shared/http";

export type Commit = {
  id: string;
  subject: string;
  author: string;
  date: string;
  parents?: string[] | null;
};
type HistoryPage = { commits?: Commit[]; more?: boolean; truncated?: boolean };

function graphRows(commits: Commit[]) {
  let lanes: string[] = [];
  const seen = new Set<string>();
  return commits
    .filter((commit) => {
      if (seen.has(commit.id)) return false;
      seen.add(commit.id);
      return true;
    })
    .map((commit) => {
      const incoming = lanes;
      const existing = incoming.indexOf(commit.id);
      const lane = existing < 0 ? incoming.length : existing;
      lanes = incoming.filter((id) => id !== commit.id);
      const parents = [...new Set(commit.parents ?? [])];
      lanes.splice(lane, 0, ...parents.filter((id) => !lanes.includes(id)));
      const x = (column: number) => 10 + column * 16;
      const edges: string[] = [];
      incoming.forEach((id, column) => {
        if (id === commit.id) edges.push(`M ${x(column)} 0 V 24`);
        else
          edges.push(
            `M ${x(column)} 0 C ${x(column)} 24 ${x(lanes.indexOf(id))} 24 ${x(lanes.indexOf(id))} 48`,
          );
      });
      parents.forEach((id) => {
        const end = x(lanes.indexOf(id));
        edges.push(`M ${x(lane)} 24 C ${x(lane)} 38 ${end} 34 ${end} 48`);
      });
      return {
        commit,
        edges,
        x: x(lane),
        width: x(Math.max(lane + 1, lanes.length)),
      };
    });
}

export function useCommitHistory(
  endpoint: string,
  repository: string,
  enabled: boolean,
) {
  return useInfiniteQuery({
    enabled,
    ...privateContentOptions,
    queryKey: [endpoint, repository, "commit-graph"],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      request<HistoryPage>(
        endpoint + "?view=graph",
        { repository, offset: pageParam },
        signal,
      ),
    getNextPageParam: (last, _pages, offset) =>
      last.more && last.commits?.length
        ? offset + last.commits.length
        : undefined,
    retry: false,
  });
}

export function CommitGraph({
  history,
  repository,
  label,
  selected,
  onSelect,
}: {
  history: ReturnType<typeof useCommitHistory>;
  repository: string;
  label: string;
  selected?: string;
  onSelect: (commit: Commit) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const button =
      list.current?.querySelector<HTMLButtonElement>("[aria-current]");
    if (button && list.current) {
      list.current.scrollTop =
        button.getBoundingClientRect().top -
        list.current.getBoundingClientRect().top +
        list.current.scrollTop -
        (list.current.clientHeight - button.offsetHeight) / 2;
      button.focus({ preventScroll: true });
    }
  }, [selected]);
  const rows = useMemo(
    () =>
      graphRows(
        history.data?.pages.flatMap((page) => page.commits ?? []) ?? [],
      ),
    [history.data],
  );
  const width = rows.reduce((width, row) => Math.max(width, row.width), 28);
  return (
    <section
      aria-label="Commit graph"
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <header className="commit-header">
        <GitGraph aria-hidden="true" />
        <div>
          <h2>Commit graph</h2>
          <p>
            {repository || "Project repository"} · {label}
          </p>
        </div>
      </header>
      <div
        ref={list}
        className="min-h-0 flex-1 overflow-auto overscroll-contain"
      >
        {history.isPending && (
          <p role="status" className="p-4">
            Loading history…
          </p>
        )}
        {history.error && (
          <ErrorNotice
            error={history.error}
            onRetry={() =>
              void (history.isFetchNextPageError
                ? history.fetchNextPage()
                : history.refetch())
            }
          />
        )}
        {history.isSuccess && !rows.length && (
          <p className="p-4 text-muted-foreground">
            No commits in this checkout.
          </p>
        )}
        {rows.some((row) => row.commit.parents == null) && (
          <p className="p-3 text-xs text-muted-foreground">
            This runtime supplied commit history without parent links.
          </p>
        )}
        <ol className="w-full" style={{ minWidth: width + 210 }}>
          {rows.map(({ commit, edges, x }) => (
            <li key={commit.id}>
              <button
                className="commit-graph-row"
                aria-current={selected === commit.id ? "location" : undefined}
                onClick={() => onSelect(commit)}
              >
                <svg
                  aria-hidden="true"
                  width={width}
                  height="48"
                  className="shrink-0 text-muted-foreground"
                >
                  {edges.map((edge, index) => (
                    <path
                      key={index}
                      d={edge}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                    />
                  ))}
                  <circle
                    cx={x}
                    cy="24"
                    r="4"
                    className="fill-background stroke-foreground"
                    strokeWidth="2"
                  />
                </svg>
                <span className="grid min-w-0 gap-0.5">
                  <span className="truncate font-medium">{commit.subject}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {commit.author} · {commit.date.slice(0, 10)}
                  </span>
                </span>
                <code className="ml-auto">{commit.id.slice(0, 8)}</code>
                {commit.parents && commit.parents.length > 1 && (
                  <span className="sr-only">
                    Merge of {commit.parents.length} parents
                  </span>
                )}
              </button>
            </li>
          ))}
        </ol>
        {history.data?.pages.some((page) => page.truncated) && (
          <p className="p-3 text-xs text-muted-foreground">
            The history response was truncated.
          </p>
        )}
        {history.hasNextPage && (
          <Button
            className="m-2"
            variant="outline"
            size="sm"
            disabled={history.isFetchingNextPage}
            onClick={() => void history.fetchNextPage()}
          >
            {history.isFetchingNextPage ? "Loading…" : "Load older commits"}
          </Button>
        )}
      </div>
    </section>
  );
}

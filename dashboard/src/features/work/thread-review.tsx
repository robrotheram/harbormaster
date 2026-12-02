import { useState } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorNotice } from "@/shared/components";
import { request } from "@/shared/http";
import type { Project } from "@/shared/types";
import {
  repositoryEndpoint,
  reviewQuery,
  type WorktreeReview,
} from "@/features/project-files/api";
import { workKeys } from "./api";
import { boardKey } from "@/features/delivery/board-api";
import { FileCode } from "./file-code";

function ReviewPatch({
  url,
  path,
  version,
}: {
  url: string;
  path: string;
  version: string;
}) {
  const patch = useQuery(reviewQuery(url, path, version));
  if (patch.isError) return <ErrorNotice error={patch.error} />;
  if (!patch.data) return <p role="status">Loading diff…</p>;
  return (
    <>
      {patch.data.truncated && <p>Showing the first 128 KiB of this diff.</p>}
      <FileCode path={path} content={patch.data.patch ?? ""} patch />
    </>
  );
}

type Props = {
  project: Project;
  work: string;
  status: UseQueryResult<WorktreeReview>;
  controls: boolean;
  running: boolean;
  finishAttempt?: string;
};
export function ThreadReview({
  project,
  work,
  controls,
  running,
  finishAttempt,
  status,
}: Props) {
  const client = useQueryClient();
  const url = repositoryEndpoint(project.id, work);
  const [message, setMessage] = useState("");
  const [expanded, setExpanded] = useState("");
  const [notice, setNotice] = useState("");
  const data = status.data;
  const files = data?.files ?? [];
  const change = useMutation({
    mutationFn: async (action: "merge-all" | "approve") => {
      if (!data) throw new Error("Refresh the review before continuing.");
      await request(url, {
        review: {
          action,
          attempt: action === "approve" ? finishAttempt : undefined,
          version: data.version,
          message: message.trim() || undefined,
        },
      });
    },
    onError: () => {
      void status.refetch();
    },
    onMutate: () => setNotice(""),
    onSuccess: async (_, action) => {
      setExpanded("");
      setMessage("");
      setNotice(
        action === "approve"
          ? "Approved and completed the task."
          : "Merged into Main checkout.",
      );
      await Promise.all([
        ...(action === "approve"
          ? [
              client.invalidateQueries({ queryKey: workKeys.list(project.id) }),
              client.invalidateQueries({ queryKey: boardKey(project.id) }),
            ]
          : []),
        client.invalidateQueries({ queryKey: [url] }),
        client.invalidateQueries({
          queryKey: [repositoryEndpoint(project.id, "main")],
        }),
        client.invalidateQueries({
          queryKey: ["project", project.id, "checkout"],
        }),
      ]);
    },
  });
  const pendingChanges = !!(data?.uncommitted || data?.commits_ahead);
  const busy = change.isPending || status.isFetching;
  return (
    <section aria-label="Worktree review" className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">
          {data?.uncommitted
            ? "Uncommitted changes"
            : data?.commits_ahead
              ? "Committed changes"
              : "Worktree review"}
        </h3>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => {
            change.reset();
            setNotice("");
            void status.refetch();
          }}
        >
          Refresh review
        </Button>
      </div>
      {notice && <p role="status">{notice}</p>}
      {status.isPending && <p role="status">Loading changes…</p>}
      {status.error && <ErrorNotice error={status.error} />}
      {change.error && <ErrorNotice error={change.error} />}
      {data && !status.isError && (
        <>
          {!!data.conflicts?.length && (
            <div role="status">
              <h4 className="font-semibold">Merge conflicts</h4>
              <p>
                Resolve these paths in the thread worktree, then refresh the
                review.
              </p>
              <ul>
                {data.conflicts.map((path) => (
                  <li key={path}>
                    <code>{path}</code>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {files.length > 0 && (
            <div>
              <p className="mb-2 text-sm text-muted-foreground">
                {files.length} changed {files.length === 1 ? "file" : "files"}
              </p>
              {files.map(({ path, status }) => (
                <div className="border-t" key={path}>
                  <button
                    type="button"
                    aria-expanded={expanded === path}
                    className="w-full py-2 text-left font-mono text-sm wrap-anywhere"
                    onClick={() => setExpanded(expanded === path ? "" : path)}
                  >
                    {expanded === path ? "▾" : "▸"} {path}{" "}
                    <span className="ml-2 font-sans text-xs text-muted-foreground">
                      {(
                        {
                          A: "Added",
                          M: "Modified",
                          D: "Deleted",
                          T: "Type changed",
                        } as Record<string, string>
                      )[status] ?? status}
                    </span>
                  </button>
                  {expanded === path && (
                    <ReviewPatch url={url} version={data.version} path={path} />
                  )}
                </div>
              ))}
            </div>
          )}
          {!data.uncommitted && !data.commits_ahead && (
            <p>No changes waiting to commit or merge.</p>
          )}
          {!!(data.uncommitted || data.commits_ahead) && (
            <>
              {running && (
                <p>
                  Wait for the current run to finish before committing or
                  merging.
                </p>
              )}
              {!controls && (
                <p>The thread controller can commit and merge these changes.</p>
              )}
            </>
          )}
          {(finishAttempt || (pendingChanges && controls)) && (
            <div className="grid justify-items-start gap-2">
              {data.uncommitted && controls && (
                <label>
                  Commit message (optional)
                  <Input
                    value={message}
                    maxLength={500}
                    disabled={busy}
                    onChange={(e) => setMessage(e.target.value)}
                  />
                </label>
              )}
              {pendingChanges && controls && (
                <p>
                  {finishAttempt
                    ? "Approval saves the thread’s changes and merges them into Main checkout."
                    : "This saves the thread’s changes and merges them into Main checkout."}
                </p>
              )}
              <Button
                disabled={
                  busy ||
                  running ||
                  !!data.conflicts?.length ||
                  (!controls && pendingChanges)
                }
                onClick={() =>
                  change.mutate(finishAttempt ? "approve" : "merge-all")
                }
              >
                {finishAttempt
                  ? change.isPending
                    ? "Approving…"
                    : "Approve and complete task"
                  : change.isPending
                    ? "Merging…"
                    : "Merge changes into Main"}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

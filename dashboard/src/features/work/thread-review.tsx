import { useState } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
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
  repository,
  path,
  version,
}: {
  url: string;
  repository: string;
  path: string;
  version: string;
}) {
  const patch = useQuery(reviewQuery(url, repository, path, version));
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
  repository: string;
  status: UseQueryResult<WorktreeReview>;
  controls: boolean;
  running: boolean;
  finishAttempt?: string;
};
export function ThreadReview(
  props: Props & { setRepository: (name: string) => void },
) {
  const repos = props.project.repositories ?? [];
  const { repository, setRepository } = props;
  return (
    <section aria-label="Worktree review" className="grid gap-3">
      {repos.length > 1 && (
        <label className="grid gap-1">
          Repository
          <NativeSelect
            value={repository}
            onChange={(e) => setRepository(e.target.value)}
          >
            {repos.map((r) => (
              <option key={r.name}>{r.name}</option>
            ))}
          </NativeSelect>
        </label>
      )}
      <RepositoryReview key={repository} {...props} />
    </section>
  );
}

function RepositoryReview({
  project,
  work,
  controls,
  running,
  finishAttempt,
  repository,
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
    mutationFn: async (action: "commit" | "merge" | "merge-complete") => {
      if (!data) throw new Error("Refresh the review before continuing.");
      await request(url, {
        repository,
        review: {
          action,
          attempt: action === "merge-complete" ? finishAttempt : undefined,
          version: data.version,
          message:
            action === "commit" ? message.trim() || undefined : undefined,
        },
      });
    },
    onMutate: () => setNotice(""),
    onSuccess: async (_, action) => {
      setExpanded("");
      setMessage("");
      setNotice(
        action === "commit"
          ? "Committed to the thread worktree."
          : action === "merge-complete"
            ? "Merged into Main checkout and completed the task."
            : "Merged into Main checkout.",
      );
      await Promise.all([
        ...(action === "merge-complete"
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
  const busy = change.isPending || status.isFetching;
  return (
    <>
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
                    <ReviewPatch
                      url={url}
                      repository={repository}
                      version={data.version}
                      path={path}
                    />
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
          {data.uncommitted ? (
            <form
              className="grid gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (controls && !running && !busy) change.mutate("commit");
              }}
            >
              <label htmlFor="thread-commit-message">
                Commit message{" "}
                <span className="text-muted-foreground">(optional)</span>
              </label>
              <div className="flex flex-wrap gap-2">
                <Input
                  id="thread-commit-message"
                  className="min-w-40 flex-1"
                  placeholder={
                    files.length === 1
                      ? "Update " + files[0].path
                      : `Update ${files.length} files`
                  }
                  value={message}
                  maxLength={500}
                  disabled={change.isPending || !controls}
                  onChange={(e) => setMessage(e.target.value)}
                />
                <Button type="submit" disabled={!controls || running || busy}>
                  {change.isPending
                    ? "Committing…"
                    : `Commit ${files.length} ${files.length === 1 ? "file" : "files"}`}
                </Button>
              </div>
            </form>
          ) : (
            !!data.commits_ahead && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p>
                  {data.commits_ahead}{" "}
                  {data.commits_ahead === 1 ? "commit" : "commits"} from this
                  thread
                </p>
                <Button
                  disabled={
                    !controls || running || busy || !!data.conflicts?.length
                  }
                  onClick={() => change.mutate("merge")}
                >
                  {change.isPending && change.variables === "merge"
                    ? "Merging…"
                    : "Merge into Main checkout"}
                </Button>
                {finishAttempt && (
                  <Button
                    disabled={
                      !controls || running || busy || !!data.conflicts?.length
                    }
                    onClick={() => change.mutate("merge-complete")}
                  >
                    Merge and complete task
                  </Button>
                )}
              </div>
            )
          )}
        </>
      )}
    </>
  );
}

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ErrorNotice, Modal } from "@/shared/components";
import { privateContentOptions } from "@/shared/private-content";
import { request } from "@/shared/http";
import {
  repositoryEndpoint,
  type WorktreeReview,
} from "@/features/project-files/api";
import { boardKey } from "@/features/delivery/board-api";
import { workKeys } from "./api";

export function DiscardThread({
  project,
  work,
  attempt,
  onClose,
}: {
  project: string;
  work: string;
  attempt: string;
  onClose: () => void;
}) {
  const url = repositoryEndpoint(project, work);
  const client = useQueryClient();
  const preview = useQuery({
    ...privateContentOptions,
    queryKey: [url, "discard-preview", attempt],
    queryFn: async ({ signal }) =>
      (
        await request<{ review: WorktreeReview }>(
          url,
          { review: { action: "discard-preview" } },
          signal,
        )
      ).review,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const discard = useMutation({
    mutationFn: (version: string) =>
      request(url, { review: { action: "discard", attempt, version } }),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: workKeys.list(project) }),
        client.invalidateQueries({ queryKey: boardKey(project) }),
        client.invalidateQueries({
          queryKey: ["project", project, "checkout", work],
        }),
        client.invalidateQueries({
          queryKey: [url],
          predicate: (q) => q.queryKey[1] !== "discard-preview",
        }),
      ]);
      onClose();
    },
  });
  const data = preview.data;
  return (
    <Modal
      title="Discard work and close task?"
      onClose={onClose}
      closeDisabled={discard.isPending}
    >
      <p>
        This removes unmerged commits and file changes from this thread’s
        project worktrees and closes the task. Main keeps its current files.
      </p>
      {preview.isPending && <p role="status">Checking all repositories…</p>}
      {preview.error && (
        <ErrorNotice
          error={preview.error}
          onRetry={() => void preview.refetch()}
        />
      )}
      {data && (
        <>
          <p>
            {data.commits_ahead ?? 0} unmerged commits ·{" "}
            {data.files?.length ?? 0} affected files
          </p>
          <ul className="max-h-52 overflow-y-auto text-sm">
            {data.files?.map((file) => (
              <li key={file.path}>
                <code>{file.path}</code>
              </li>
            ))}
          </ul>
        </>
      )}
      {discard.error && (
        <ErrorNotice
          error={discard.error}
          onRetry={() => {
            discard.reset();
            void preview.refetch();
          }}
        />
      )}
      <div className="flex justify-end gap-2">
        <Button
          variant="outline"
          onClick={onClose}
          disabled={discard.isPending}
        >
          Cancel
        </Button>
        <Button
          variant="destructive"
          disabled={
            !data ||
            preview.isFetching ||
            preview.isError ||
            discard.isPending ||
            discard.isError
          }
          onClick={() => data && discard.mutate(data.version)}
        >
          Discard work and close task
        </Button>
      </div>
    </Modal>
  );
}

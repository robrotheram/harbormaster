import {
  useMutation,
  useMutationState,
  useQueryClient,
} from "@tanstack/react-query";
import { snapshotOptions } from "@/features/platform/api";
import { APIError } from "@/shared/http";
import { keys } from "@/shared/query-keys";
import type { Workspace } from "@/shared/types";
import { workspacesApi } from "./api";

const mutationKey = ["worker-power"];
type Request = {
  worker: string;
  project: string;
  shared?: boolean;
  action: "start" | "stop";
  key: string;
};

export function useLastWorkerPower(id: string) {
  return useMutationState({
    filters: {
      mutationKey,
      predicate: (m) =>
        (m.state.variables as Request | undefined)?.worker === id,
    },
    select: (m) => ({
      status: m.state.status,
      error: m.state.error,
      operation: m.state.variables as Request,
    }),
  }).at(-1);
}

export function useWorkerPowerRequest() {
  const client = useQueryClient();
  const { mutateAsync } = useMutation({
    mutationKey,
    mutationFn: async ({ worker, action, key }: Request) => {
      if (action === "stop") {
        await workspacesApi.stop(worker, key);
        return;
      }
      try {
        await workspacesApi.start(worker, key);
      } catch (error) {
        if (!(error instanceof APIError && error.code === "NOT_READY"))
          throw error;
      }
    },
    onSettled: async (_, __, { project, shared }) => {
      await Promise.all([
        client.invalidateQueries({ queryKey: keys.project(project) }),
        client.invalidateQueries({ queryKey: snapshotOptions().queryKey }),
        shared &&
          client.invalidateQueries({
            predicate: (q) =>
              q.queryKey[0] === "project" &&
              q.queryKey[1] !== project &&
              q.queryKey[2] === "workspaces",
          }),
      ]);
    },
  });
  return async (
    worker: Workspace,
    project: string,
    action: Request["action"],
    key: string,
  ) => {
    if (
      client.isMutating({
        mutationKey,
        predicate: (m) =>
          (m.state.variables as Request | undefined)?.worker === worker.id,
      })
    )
      throw new Error(
        "A lifecycle request is already running for this worker.",
      );
    await mutateAsync({
      worker: worker.id,
      project,
      shared: worker.shared,
      action,
      key,
    });
  };
}

import { queryOptions } from "@tanstack/react-query";
import { privateContentOptions } from "@/shared/private-content";
import { request } from "@/shared/http";

export type BuildSpace = { id: string; name: string; work_ids: string[] };
export const buildSpacesKey = (project: string) =>
  ["project", project, "build-spaces"] as const;
const path = (project: string) =>
  "/projects/" + encodeURIComponent(project) + "/build-spaces";

export function buildSpacesOptions(project: string, identity: string) {
  return queryOptions({
    ...privateContentOptions,
    queryKey: [...buildSpacesKey(project), identity],
    queryFn: async ({ signal }) => {
      const response = await request<{ items: BuildSpace[] }>(
        path(project),
        undefined,
        signal,
      );
      return (response.items ?? []).map((space) => ({
        ...space,
        work_ids: space.work_ids ?? [],
      }));
    },
    refetchInterval: 15000,
    staleTime: 5000,
    retry: false,
  });
}

export function attachWork(
  project: string,
  input: { id: string; name?: string; work: string },
) {
  return request<BuildSpace>(path(project), input);
}
export function renameSpace(project: string, id: string, name: string) {
  return request<BuildSpace>(path(project), { id, name });
}

import { request } from "@/shared/http";
import type { Project, ProjectRepository } from "@/shared/types";
export const projectsApi = {
  list: (signal?: AbortSignal) =>
    request<{ items: Project[] }>("/projects", undefined, signal).then(
      (x) => x.items,
    ),
  rename: (id: string, name: string) =>
    request<Project>(`/projects/${encodeURIComponent(id)}/rename`, { name }),
  create: (
    name: string,
    idempotency_key: string,
    sample = false,
    repositories?: ProjectRepository[],
  ) =>
    request<Project>("/projects", {
      name,
      repositories,
      idempotency_key,
      ...(sample ? { sample: true } : {}),
    }),
};

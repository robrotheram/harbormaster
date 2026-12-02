import { request } from "@/shared/http";
import { privateContentOptions } from "@/shared/private-content";

export function repositoryEndpoint(project: string, checkout: string) {
  return `/projects/${encodeURIComponent(project)}/checkouts/${encodeURIComponent(checkout)}/repository`;
}

export type WorktreeReview = {
  version: string;
  files?: { path: string; status: string }[];
  conflicts?: string[];
  uncommitted?: boolean;
  commits_ahead?: number;
  patch?: string;
  truncated?: boolean;
};

export function reviewQuery(
  url: string,
  repository: string,
  path?: string,
  version?: string,
) {
  const review = { action: "status", path, version };
  return {
    ...privateContentOptions,
    queryKey: [url, repository, review],
    queryFn: async ({ signal }: { signal: AbortSignal }) =>
      (
        await request<{ review: WorktreeReview }>(
          url,
          { repository, review },
          signal,
        )
      ).review,
    retry: false,
  };
}

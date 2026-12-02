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

export function reviewQuery(url: string, path?: string, version?: string) {
  const review = { action: "approval-preview", path, version };
  return {
    ...privateContentOptions,
    queryKey: [url, review],
    queryFn: async ({ signal }: { signal: AbortSignal }) =>
      (await request<{ review: WorktreeReview }>(url, { review }, signal))
        .review,
    retry: false,
  };
}

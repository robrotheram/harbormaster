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

export type SavedEntry = {
  name: string;
  path: string;
  kind: "file";
  version: string;
  size: number;
};

export async function encodeFile(file: File) {
  if (file.size > 1_048_576)
    throw new Error("Choose a file of 1 MiB or smaller.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 8192)));
  }
  return btoa(chunks.join(""));
}

export function projectFileTreeOptions(project: string) {
  return {
    ...privateContentOptions,
    queryKey: ["project", project, "files", "tree"],
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const entries: SavedEntry[] = [];
      let after = "";
      do {
        const page = await request<{ items: SavedEntry[]; next: string }>(
          `/projects/${encodeURIComponent(project)}/files?${new URLSearchParams({ view: "tree", after })}`,
          undefined,
          signal,
        );
        entries.push(...page.items);
        after = page.next;
      } while (after);
      return entries;
    },
  };
}

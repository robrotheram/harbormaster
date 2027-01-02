import { base64Bytes, decodeFilePreview } from "@/shared/file-content";
import { request } from "@/shared/http";
import { privateContentOptions } from "@/shared/private-content";

export function repositoryEndpoint(project: string, checkout: string) {
  return `/projects/${encodeURIComponent(project)}/checkouts/${encodeURIComponent(checkout)}/repository`;
}

export type RepositoryResult = {
  branch?: string;
  name: string;
  head: string;
  target: string;
  tree: string;
  pending: boolean;
  expected_head?: string;
  integrated_head?: string;
};

export type WorktreeReview = {
  version: string;
  files?: {
    path: string;
    status: string;
    fingerprint?: string;
    added?: number;
    deleted?: number;
    repo?: string;
  }[];
  repositories?: RepositoryResult[];
  conflicts?: string[];
  uncommitted?: boolean;
  commits_ahead?: number;
  patch?: string;
  truncated?: boolean;
};

export function reviewFileQuery(
  url: string,
  path: string,
  version: string,
  side: "before" | "after",
) {
  const review = { action: "approval-preview", path, version, file_side: side };
  return {
    ...privateContentOptions,
    queryKey: [url, review],
    retry: false,
    staleTime: Infinity,
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const { review: result } = await request<{
        review: { version: string; file?: { path: string; content?: string } };
      }>(url, { review }, signal);
      if (result.version !== version || result.file?.path !== path)
        throw new Error("The reviewed file is unavailable.");
      const bytes = base64Bytes(result.file.content ?? "");
      return {
        ...decodeFilePreview(bytes),
        prefix: bytes.slice(0, 64),
      };
    },
  };
}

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
  file_id?: string;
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

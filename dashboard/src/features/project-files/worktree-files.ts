import type { QueryClient } from "@tanstack/react-query";
import { boardKey } from "../delivery/board-api";
import { featureKey } from "../delivery/feature-api";
import { workKeys } from "../work/api";
import { request } from "@/shared/http";
import { repositoryEndpoint } from "./api";

export const editLimit = 1024 * 1024;

export type WorktreeChange = { path: string; attempt: string } & (
  | { action: "create"; text: string }
  | { action: "edit"; original: Blob; text: string }
  | { action: "delete"; original: Blob }
);

export function filePathError(path: string) {
  const parts = path.split("/");
  if (
    !path.trim() ||
    parts.some((part) => !part || part === "." || part === "..") ||
    /[\\\0\r\n]/.test(path) ||
    new TextEncoder().encode(path).length > 512
  )
    return "Enter a relative file path, such as src/app.ts.";
  if (
    parts.some(
      (part) =>
        [".git", ".t3", ".codex", ".claude", "work-requests", ".env"].includes(
          part,
        ) ||
        (part.startsWith(".env.") &&
          part !== ".env.example" &&
          part !== ".env.sample"),
    )
  )
    return "This path is reserved. Choose another file.";
}

export function fileText(draft: string, original: string) {
  return original.includes("\r\n") ? draft.replaceAll("\n", "\r\n") : draft;
}

export async function changeWorktreeFile(
  client: QueryClient,
  project: string,
  work: string,
  change: WorktreeChange,
) {
  const { action, attempt, path } = change;
  const invalid = filePathError(path);
  if (invalid) throw new Error(invalid);
  let version: string | undefined;
  let message = action === "delete" ? undefined : change.text;
  if (action !== "create") {
    if (!crypto.subtle)
      throw new Error(
        "Use HTTPS or localhost to verify the original file before changing it.",
      );
    const bytes = await change.original.arrayBuffer();
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    version = Array.from(new Uint8Array(hash), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    if (
      action === "edit" &&
      new Uint8Array(bytes, 0, Math.min(3, bytes.byteLength)).join(",") ===
        "239,187,191"
    )
      message = "\uFEFF" + message;
  }
  if (
    message !== undefined &&
    (message.includes("\0") || new Blob([message]).size > editLimit)
  )
    throw new Error("Save UTF-8 text up to 1 MiB without null characters.");
  const endpoint = repositoryEndpoint(project, work);
  await request(endpoint, {
    review: { action, attempt, path, version, message },
  });
  await Promise.all(
    [
      ["project", project, "checkout", work],
      ["project", project, "workspace-files", work],
      ["project", project, "workspace-file", work],
      [endpoint],
      workKeys.list(project),
      boardKey(project),
      featureKey(project),
    ].map((queryKey) => client.invalidateQueries({ queryKey })),
  );
}

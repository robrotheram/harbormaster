import type { LineReference } from "../file-viewer/file-code";

type Changed = { path: string };
export type Thread = {
  id: string;
  messages: { author: string; text: string; at: string }[];
  resolved_by?: string;
  attempt: string;
  path?: string;
  version?: string;
  line?: LineReference;
};
export function reviewLocation(path: string, line?: LineReference) {
  return (
    path +
    (line
      ? ` · ${line.side === "before" ? "Old " : ""}L${line.start}${line.end !== line.start ? "–" + line.end : ""}`
      : "")
  );
}

// Match explicit paths and unambiguous filenames only. Never navigate to a
// target from the agent's text unless it's in this revision's change list.
export function reportedPaths(files: Changed[], report: string) {
  const paths = new Set(files.map((f) => f.path));
  const names = new Map<string, string | null>();
  for (const path of paths) {
    const name = path.split("/").at(-1)!;
    names.set(name, names.has(name) ? null : path);
  }
  const mentioned = new Set<string>();
  for (const token of report.matchAll(/`([^`\n]+)`|[\p{L}\p{N}_./-]+/gu)) {
    const value = (token[1] ?? token[0])
      .replace(/^\.\//, "")
      .replace(/[.,]+$/, "")
      .replace(/:\d+(?::\d+)?$/, "");
    const match = paths.has(value) ? value : names.get(value);
    if (match) mentioned.add(match);
  }
  return [...mentioned];
}

export function reviewSuggestions(
  threads: Thread[],
  attempt: string | undefined,
  version: string | undefined,
  files: Changed[],
) {
  const paths = new Set(files.map((f) => f.path));
  return threads.flatMap((t) => {
    if (t.resolved_by || !attempt || t.attempt !== attempt || !t.messages[0])
      return [];
    if (!t.path) return [t.messages[0].text];
    if (!version || version !== t.version || !paths.has(t.path)) return [];
    return [reviewLocation(t.path, t.line) + " — " + t.messages[0].text];
  });
}

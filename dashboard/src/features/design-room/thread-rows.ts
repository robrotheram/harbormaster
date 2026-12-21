import type { DesignThread } from "./room-sync";
export const mainThread: DesignThread = { id: "", title: "Main conversation" };
export function threadRows(threads: DesignThread[], archived: boolean) {
  const all = [mainThread, ...threads];
  const titles = new Map(all.map((t) => [t.id, t.title]));
  const visible = all.filter((t) => !!t.archived === archived);
  const visibleIDs = new Set(visible.map((t) => t.id));
  const children = new Map<string, DesignThread[]>();
  const stack: { thread: DesignThread; depth: number; parent: string }[] = [];
  for (const thread of visible) {
    const parent = thread.parent_id ?? "";
    if (!thread.fork_revision || !visibleIDs.has(parent)) {
      stack.push({
        thread,
        depth: 0,
        parent: thread.fork_revision
          ? (titles.get(parent) ?? "a deleted thread")
          : "",
      });
    } else {
      const forks = children.get(parent) ?? [];
      forks.push(thread);
      children.set(parent, forks);
    }
  }
  const rows = [];
  while (stack.length) {
    const row = stack.pop()!;
    rows.push(row);
    for (const fork of children.get(row.thread.id) ?? []) {
      stack.push({
        thread: fork,
        depth: row.depth + 1,
        parent: row.thread.title,
      });
    }
  }
  return rows;
}

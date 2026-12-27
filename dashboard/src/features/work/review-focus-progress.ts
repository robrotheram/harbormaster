import type { WorktreeReview } from "../project-files/api";

type Progress = {
  version: string;
  fingerprints?: string[];
  viewed: string[];
};
type Entry = Progress & { task: string };

const maxFiles = 2048;
const maxTasks = 24;
const digest = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const validList = (list: unknown): list is string[] =>
  Array.isArray(list) && list.length <= maxFiles && list.every(digest);
const fallback = new Map<string, string>();

// Keep signed-in accounts separate. Local operators have tab-scoped storage,
// and anonymous sessions or blocked browser storage use only tab memory.
export function reviewStorage(identity: string, persistent: boolean) {
  const prefix = (name: string) =>
    JSON.stringify(["harbormaster.review", identity, name]);
  const storage = () =>
    persistent
      ? localStorage
      : identity === "local"
        ? sessionStorage
        : undefined;
  function read(name: string) {
    const key = prefix(name);
    try {
      return fallback.get(key) ?? storage()?.getItem(key);
    } catch {
      return fallback.get(key);
    }
  }
  function write(name: string, value: string) {
    const key = prefix(name);
    try {
      const target = storage();
      if (target) {
        target.setItem(key, value);
        fallback.delete(key);
        return;
      }
    } catch {
      /* Storage may be full or disabled. */
    }
    fallback.set(key, value);
  }
  function recent(): Entry[] {
    try {
      const entries = JSON.parse(read("progress") ?? "[]");
      if (Array.isArray(entries))
        return entries
          .slice(0, maxTasks)
          .filter(
            (e) =>
              e &&
              typeof e.task === "string" &&
              digest(e.version) &&
              validList(e.viewed) &&
              (e.fingerprints === undefined || validList(e.fingerprints)),
          );
    } catch {
      /* A missing or unreadable record starts a fresh comparison. */
    }
    return [];
  }
  return {
    showRatings: () => read("ratings") !== "hidden",
    setRatings: (show: boolean) => write("ratings", show ? "shown" : "hidden"),
    load: (task: string): Progress | undefined =>
      recent().find((entry) => entry.task === task),
    save(task: string, review: WorktreeReview, viewed: Set<string>) {
      if (!digest(review.version)) return;
      const files = review.files ?? [];
      const ids = files.map((f) => f.fingerprint);
      const record: Entry = {
        task,
        version: review.version,
        fingerprints:
          !review.truncated && review.files && validList(ids) ? ids : undefined,
        viewed: files
          .filter((f) => viewed.has(f.path))
          .map((f) => f.fingerprint)
          .filter(digest)
          .slice(0, maxFiles),
      };
      // Limit each reviewer to the most recently reviewed tasks and bound
      // total digest count even when several of those tasks are very large.
      const entries = [record];
      let budget =
        16000 - record.viewed.length - (record.fingerprints?.length ?? 0);
      for (const old of recent()) {
        if (old.task === task) continue;
        budget -= old.viewed.length + (old.fingerprints?.length ?? 0);
        if (budget < 0 || entries.length >= maxTasks) break;
        entries.push(old);
      }
      write("progress", JSON.stringify(entries));
    },
  };
}

export function sinceReview(review?: WorktreeReview, prior?: Progress) {
  if (
    !review?.files ||
    review.truncated ||
    !prior?.fingerprints ||
    prior.version === review.version
  )
    return;
  const before = new Set(prior.fingerprints);
  const changed = new Set<string>();
  for (const file of review.files) {
    if (!digest(file.fingerprint)) return;
    if (!before.has(file.fingerprint)) changed.add(file.path);
  }
  return changed;
}

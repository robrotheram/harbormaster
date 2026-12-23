import type { WorktreeReview } from "../project-files/api";
import { reportedPaths, type Thread } from "./review-context";

// A filename can rule out common media. Other selections still require
// a non-binary, revision-matched patch before starting a research task.
export function likelyBinary(path: string) {
  return /\.(woff2?|ttf|otf|eot|webp|avif|png|jpe?g|gif|ico|mp[34]|wav|webm|pdf|zip|wasm|jxl|flac|gz|tar|exe|dll|bin)$/i.test(
    path,
  );
}

type ChangedFile = NonNullable<WorktreeReview["files"]>[number];
type FocusInput = {
  files: ChangedFile[];
  threads: Thread[];
  attempt?: string;
  version?: string;
  conflicts?: string[];
  agentReply: string;
  viewed: string[];
  paths?: string[];
};

// Navigation hints only. A name or a mention cannot establish whether a
// change works. Keep the file list and the reviewer's progress independent.
export function reviewFocus({
  files,
  threads,
  attempt,
  version,
  conflicts,
  agentReply,
  viewed,
  paths,
}: FocusInput) {
  const conflicted = new Set(conflicts);
  const checked = new Set(paths ? [] : viewed);
  const mentioned = new Set(agentReply ? reportedPaths(files, agentReply) : []);
  const discussion = new Map<string, boolean>();
  for (const t of threads) {
    if (!t.path || t.resolved_by || !attempt || !version) continue;
    if (t.attempt !== attempt || t.version !== version) continue;
    discussion.set(t.path, !!(t.blocking || discussion.get(t.path)));
  }

  function priority({
    path,
    status,
  }: ChangedFile): [number, string] | undefined {
    if (conflicted.has(path)) return [0, "Merge conflict"];
    if (discussion.get(path)) return [1, "Blocking comment"];
    if (discussion.has(path)) return [2, "Unresolved comments"];
    if (checked.has(path)) return;

    // Don't fill the shortlist with incidental assets or generated output.
    if (
      /(^|\/)(generated|vendor|node_modules|dist|coverage)\/|\.(generated|min|pb)\./i.test(
        path,
      ) ||
      /\.(map|lock|lockb)$|(^|\/)(package-lock\.json|pnpm-lock\.yaml|go\.sum)$/i.test(
        path,
      ) ||
      likelyBinary(path)
    )
      return mentioned.has(path) ? [10, "Mentioned by the agent"] : undefined;
    if (
      /(^|[./_-])(auth(n|z|entication|orization)?|oauth|permissions?|polic(y|ies)|roles?|acl|rbac|access)([./_-]|$)/i.test(
        path,
      )
    )
      return [3, "Check access rules"];
    if (
      /(^|\/)(\.github\/workflows|\.gitlab-ci|ci|deploy|dockerfile|jenkinsfile)([./_-]|$)/i.test(
        path,
      )
    )
      return [4, "Build or deployment"];
    if (
      /(^|\/)(migrations?|schema|openapi|swagger|contracts?)([./_-]|$)|\.(proto|graphql|sql)$/i.test(
        path,
      )
    )
      return [5, "Check compatibility"];
    if (status === "D") return [6, "Deleted"];
    if (mentioned.has(path)) return [7, "Mentioned by the agent"];
    if (/(^|[./_-])(__tests__|tests?|spec)([./_-]|$)/i.test(path))
      return [9, "Check tests"];
    if (
      /\.(go|py|[cm]?[jt]sx?|css|html?|vue|svelte|rb|rs|java|kt|swift|cs|cc|cpp|c|h|php|sh)$/i.test(
        path,
      )
    )
      return [8, "Check behavior"];
    return [10, "Changed file"];
  }

  // While Focus is open, keep the selected files in place, but update
  // their reasons as reviewers resolve comments or new blockers arrive.
  if (paths) {
    const current = new Map(files.map((f) => [f.path, f]));
    return paths.flatMap((path) => {
      const file = current.get(path);
      return file
        ? [{ path, reason: priority(file)?.[1] ?? "Selected file" }]
        : [];
    });
  }
  return files
    .flatMap((file) => {
      const rank = priority(file);
      return rank
        ? [{ path: file.path, weight: rank[0], reason: rank[1] }]
        : [];
    })
    .sort((a, b) => a.weight - b.weight)
    .slice(0, 5)
    .map(({ path, reason }) => ({ path, reason }));
}

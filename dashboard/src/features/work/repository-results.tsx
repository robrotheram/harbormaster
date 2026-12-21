import type { WorktreeReview } from "../project-files/api";

function Revision({ value }: { value: string }) {
  return (
    <code className="select-all" title={value}>
      {value.slice(0, 9)}
    </code>
  );
}

export function RepositoryResults({ data }: { data?: WorktreeReview }) {
  const repos = data?.repositories?.filter(
    (r) =>
      r.name || r.pending || r.expected_head || data.repositories?.length === 1,
  );
  if (!repos?.length) return null;
  const integrated = repos.filter((r) => r.integrated_head).length;
  const pending = repos.filter((r) => r.pending).length;
  const interrupted = repos.some((r) => r.expected_head && !r.integrated_head);
  const summary = interrupted
    ? integrated
      ? "Partially integrated"
      : "Integration interrupted"
    : pending
      ? "Proposed changes"
      : "Main checkout";

  return (
    <details
      className="border-b border-border px-3 py-2 text-xs"
      open={interrupted || undefined}
    >
      <summary className="cursor-pointer select-none py-1">
        <strong className={interrupted ? "text-[var(--review-red)]" : ""}>
          {summary}
        </strong>
        <span className="ml-2 text-muted-foreground">
          {integrated ? `${integrated} integrated locally · ` : ""}
          {pending ? `${pending} pending · ` : ""}
          {repos.length} {repos.length === 1 ? "repository" : "repositories"}
        </span>
      </summary>
      {interrupted && (
        <p role="status">
          {pending
            ? "Resolve the failed merge and refresh this review. Recheck the remaining changes before accepting them. Integration skips commits already in Main."
            : "The expected commit is missing from Main. Check the commit history before proceeding."}
        </p>
      )}
      <ul className="mt-1 divide-y divide-border">
        {repos.map((repo) => (
          <li
            key={repo.name}
            className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-1.5"
          >
            <strong className="[overflow-wrap:anywhere]">
              {repo.name || "Project root"}
            </strong>
            <span>
              {repo.integrated_head
                ? repo.pending
                  ? "Previous changes integrated · New changes pending"
                  : "Integrated locally"
                : repo.expected_head
                  ? "Not integrated"
                  : repo.pending
                    ? "Pending"
                    : "Unchanged"}
            </span>
            <span className="basis-full text-muted-foreground">
              {repo.expected_head && (
                <>
                  Expected Main <Revision value={repo.expected_head} /> ·{" "}
                </>
              )}
              {repo.integrated_head && (
                <>
                  Result <Revision value={repo.integrated_head} /> ·{" "}
                </>
              )}
              Main <Revision value={repo.target} /> · Task{" "}
              <Revision value={repo.head} /> · Tree{" "}
              <Revision value={repo.tree} />
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

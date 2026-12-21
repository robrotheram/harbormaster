import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/shared/components";
import { request } from "@/shared/http";
import { privateContentOptions } from "@/shared/private-content";
import { repositoryEndpoint } from "./api";

type Counts = { ahead?: number; behind?: number };
type Checkout = Counts & {
  commits?: { id: string }[];
  remote?: string;
  tracking?: string;
};
type Comparison = Counts & {
  checked_at: string;
  remote_head: string;
};

export function useMainCheckout(project: string, repository: string) {
  const url = repositoryEndpoint(project, "main");
  return useQuery({
    ...privateContentOptions,
    queryKey: [url, repository, "checkout"],
    queryFn: ({ signal }) => request<Checkout>(url, { repository }, signal),
    retry: false,
  });
}

export function ComparisonResult({
  check,
  stale,
  failed,
}: {
  check?: Comparison;
  stale: boolean;
  failed: boolean;
}) {
  return (
    <span
      role="status"
      className="block text-xs leading-relaxed text-muted-foreground"
    >
      {failed && (
        <strong className="text-destructive">Unable to refresh. </strong>
      )}
      {stale && <strong>Main has changed. </strong>}
      {check ? (
        <>
          Last check{" "}
          <time dateTime={check.checked_at}>
            {new Date(check.checked_at).toLocaleString()}
          </time>
          {" · "}
          {check.ahead ?? 0} ahead and {check.behind ?? 0} behind{" "}
          <code title={check.remote_head}>
            {check.remote_head.slice(0, 12)}
          </code>
        </>
      ) : (
        "No recent remote check"
      )}
    </span>
  );
}

export function RemoteCheck({
  project,
  repository,
  checkout,
  branch = "",
  compact = false,
}: {
  project: string;
  repository: string;
  checkout: Checkout;
  branch?: string;
  compact?: boolean;
}) {
  const url = repositoryEndpoint(project, "main");
  const head = checkout.commits?.[0]?.id;
  // Only an explicit click may contact the remote. Keep the last successful
  // comparison in memory, scoped to its exact origin and requested branch.
  const compare = useQuery({
    queryKey: [url, repository, "compare", checkout.remote, branch],
    enabled: false,
    retry: false,
    queryFn: async ({ signal }) => {
      const check = await request<Comparison>(
        url,
        { repository, compare: true, branch },
        signal,
      );
      if (!check.remote_head || !Number.isFinite(Date.parse(check.checked_at)))
        throw new Error("The remote did not return a complete comparison.");
      return { head, check };
    },
  });
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0 flex-1 basis-52">
        {compact && (
          <span className="block truncate text-xs" title={checkout.remote}>
            Default branch · {checkout.remote?.replace(/^https:\/\//, "")}
          </span>
        )}
        <ComparisonResult
          check={compare.data?.check}
          stale={!!compare.data && compare.data.head !== head}
          failed={compare.isError}
        />
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-label={compact ? `Check remote for ${repository}` : undefined}
        disabled={compare.isFetching}
        onClick={() => void compare.refetch()}
      >
        {compare.isFetching ? "Checking…" : "Check remote"}
      </Button>
      {compare.error && <ErrorNotice error={compare.error} />}
    </div>
  );
}

export function ServiceCheckouts({
  project,
  names,
}: {
  project: string;
  names: string[];
}) {
  if (!names.length) return null;
  return (
    <section className="mt-5" aria-label="Service checkouts">
      <h3>Main checkouts</h3>
      <ul className="divide-y border-y">
        {names.map((name) => (
          <ServiceCheckout key={name} project={project} repository={name} />
        ))}
      </ul>
    </section>
  );
}

function ServiceCheckout({
  project,
  repository,
}: {
  project: string;
  repository: string;
}) {
  const local = useMainCheckout(project, repository);
  const head = local.data?.commits?.[0]?.id;
  return (
    <li className="grid gap-1 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-x-2">
        <strong className="wrap-anywhere">{repository}</strong>
        {head && <code title={head}>{head.slice(0, 12)}</code>}
        {local.isPending
          ? "Reading checkout…"
          : local.isError
            ? "Checkout unavailable"
            : !head && "No commit available"}
      </div>
      {local.error && (
        <ErrorNotice error={local.error} onRetry={() => void local.refetch()} />
      )}
      {local.data &&
        !local.error &&
        (local.data.remote ? (
          <RemoteCheck
            project={project}
            repository={repository}
            checkout={local.data}
            compact
          />
        ) : (
          <span className="text-muted-foreground">No origin available</span>
        ))}
    </li>
  );
}

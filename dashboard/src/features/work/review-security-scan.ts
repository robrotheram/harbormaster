import { useMemo } from "react";
import {
  queryOptions,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useUserSession } from "@/features/auth/session";
import { request } from "@/shared/http";
import { privateContentOptions } from "@/shared/private-content";
import {
  excerptBlock,
  normalizeScan,
  urgentFinding,
  type ProjectScan,
} from "./review-security.model";

type Revision = { work: string; attempt: string; version: string };

function useIdentity() {
  const session = useUserSession();
  return session.status === "authenticated" ? session.user.id : session.status;
}

function scanOptions(
  project: string,
  identity: string,
  { work, attempt, version }: Revision,
  refresh = false,
) {
  return queryOptions({
    ...privateContentOptions,
    queryKey: [
      "project",
      project,
      "review-security",
      identity,
      work,
      attempt,
      version,
    ],
    queryFn: async ({ signal, client, queryKey }) => {
      const data = await request<ProjectScan>(
        `/projects/${encodeURIComponent(project)}/checkouts/${encodeURIComponent(work)}/security`,
        { attempt, version, refresh: refresh || undefined },
        signal,
      );
      const scan = normalizeScan(data, version);
      if (scan.status === "running") {
        // Keep prior warnings visible for this exact revision until the rescan
        // completes. Running scans carry no verification for agent excerpts.
        const last = client.getQueryData<ProjectScan>(queryKey);
        if (last?.version === version && last.findings?.length)
          return { ...scan, findings: last.findings };
      }
      return scan;
    },
    retry: false,
    enabled: !!(project && work && attempt && version),
    staleTime: refresh ? 0 : 60_000,
    refetchInterval: (q) =>
      !q.state.error && q.state.data?.status === "running" ? 2000 : false,
  });
}

export function useReviewSecurity(
  project: string,
  work: string,
  attempt: string,
  version: string,
  enabled = true,
) {
  const client = useQueryClient();
  const identity = useIdentity();
  const revision = { work, attempt, version };
  const options = scanOptions(project, identity, revision);
  const active = enabled && !!options.enabled;
  const query = useQuery({ ...options, enabled: active });
  const data = active && query.isSuccess ? query.data : undefined;
  const counts = useMemo(() => {
    const findings = data?.findings ?? [];
    const current = findings.filter((row) => row.change !== "Fixed");
    return { findings, current, urgent: current.filter(urgentFinding) };
  }, [data]);
  return {
    ...counts,
    version,
    scanner: data?.scanner,
    skipped: data?.skipped ?? [],
    status: (active && query.isFetching
      ? "running"
      : (data?.status ?? "unavailable")) as ProjectScan["status"],
    canRescan: active && !query.isFetching && data?.status !== "running",
    rescan: () => {
      // All open views observe the same cache entry. Only this request refreshes
      // the worker scan. Subsequent status polls use the regular query.
      void client
        .fetchQuery(scanOptions(project, identity, revision, true))
        .catch(() => {
          // The query owns the unavailable state and retry action.
        });
    },
  };
}

export type ReviewSecurity = ReturnType<typeof useReviewSecurity>;

// The feature review can span several tasks. Request one scan per revision
// and share it with the task review if the two are open together.
export function useExcerptChecks(
  project: string,
  files: (Revision & { path: string })[],
) {
  const identity = useIdentity();
  const revisions = [...new Map(files.map((f) => [f.work, f])).values()];
  const queries = useQueries({
    queries: revisions.map((file) => ({
      ...scanOptions(project, identity, file),
      refetchOnMount: "always" as const,
    })),
  });
  const pending = queries.some(
    (q) => q.isFetching || (q.isSuccess && q.data.status === "running"),
  );
  const withheld = files.flatMap((file) => {
    const query =
      queries[
        revisions.findIndex(
          (r) =>
            r.work === file.work &&
            r.attempt === file.attempt &&
            r.version === file.version,
        )
      ];
    const reason = excerptBlock(
      query?.isSuccess ? query.data : undefined,
      file.path,
    );
    return reason ? [`${file.path} — ${reason}.`] : [];
  });
  return { pending, withheld };
}

import {
  retryTransient,
  pollUnlessBlocked,
  refocusUnlessBlocked,
} from "@/shared/query-policy";
import { APIError } from "@/shared/http";
interface Snapshot {
  version?: string;
  scope?: "services";
  generated_at: string;
  services?: {
    items: {
      name: string;
      status: string;
      reason_code?: string;
      observed_at?: string;
    }[];
  };
  usage?: {
    running_workspaces?: number;
    cpu_quota?: number;
    memory_quota_bytes?: number;
    cpu_allocated?: number;
    memory_allocated_bytes?: number;
  };
}
async function readPlatform<T>(
  resource: "health" | "snapshot",
  signal: AbortSignal,
): Promise<T> {
  const timeout = AbortSignal.timeout(15000);
  let r: Response;
  try {
    r = await fetch(`/dashboard-api/v1/${resource}`, {
      signal: AbortSignal.any([signal, timeout]),
      cache: "no-store",
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new APIError(
      timeout.aborted ? "REQUEST_TIMEOUT" : "NETWORK_UNAVAILABLE",
      0,
    );
  }
  if (!r.ok) {
    const body = await r.json().catch(() => ({}));
    throw new APIError(
      typeof body.code === "string" ? body.code : "UNAVAILABLE",
      r.status,
    );
  }
  try {
    return (await r.json()) as T;
  } catch {
    throw new APIError("UNAVAILABLE", r.status);
  }
}

export const snapshotOptions = () => ({
  queryKey: ["platform", "snapshot"],
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    readPlatform<Snapshot>("snapshot", signal),
  refetchInterval: pollUnlessBlocked(5000),
  retry: retryTransient,
  retryOnMount: false,
  refetchOnWindowFocus: refocusUnlessBlocked,
  refetchOnReconnect: refocusUnlessBlocked,
  refetchOnMount: refocusUnlessBlocked,
});

export const healthOptions = () => ({
  queryKey: ["platform", "health"],
  queryFn: async ({ signal }: { signal: AbortSignal }) => {
    const data = await readPlatform<{ status: string; version?: string }>(
      "health",
      signal,
    );
    return {
      status: ["healthy", "degraded", "unknown"].includes(data?.status)
        ? data.status
        : "unknown",
      version: data?.version,
    };
  },
  staleTime: 30000,
  refetchInterval: pollUnlessBlocked(30000),
  retry: retryTransient,
});

import type {
  ConnectionPolicy,
  GlobalConnectionProfile,
  Workspace,
} from "@/shared/types";
export function parseDestinations(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/\r?\n/)
        .map((v) => v.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}
export function isGitHubOnly(policy: ConnectionPolicy | undefined) {
  return (
    policy?.mode === "allowlist" &&
    policy.destinations.length === 1 &&
    policy.destinations[0] === "github.com:443"
  );
}
// Presentation only. The control plane remains the authority on allowed changes.
export function connectionChangeNeedsStop(
  workspace: Pick<Workspace, "state" | "connection_mode">,
  policy: ConnectionPolicy,
) {
  return (
    workspace.state !== "STOPPED" &&
    (policy.mode === "open") !== (workspace.connection_mode === "open")
  );
}

export function profileIDs(worker?: Workspace) {
  return (
    worker?.connection_profile_ids ??
    (worker?.connection_profile_id ? [worker.connection_profile_id] : [])
  );
}

export function profileUpdatePending(
  worker: Workspace,
  profile: GlobalConnectionProfile,
) {
  const applied =
    worker.connection_profile_revisions?.[profile.id] ??
    (profile.id === worker.connection_profile_id
      ? worker.connection_profile_revision
      : undefined);
  return applied !== undefined && profile.revision > applied;
}

export function combinedPolicy(
  profiles: GlobalConnectionProfile[],
): ConnectionPolicy | undefined {
  if (!profiles.length) return;
  if (profiles.length === 1) return profiles[0].policy;
  if (profiles.some((p) => p.policy.mode !== "allowlist")) return;
  return {
    mode: "allowlist",
    destinations: [
      ...new Set(profiles.flatMap((p) => p.policy.destinations ?? [])),
    ],
  };
}

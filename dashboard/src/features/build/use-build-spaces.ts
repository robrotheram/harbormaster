import { useQuery } from "@tanstack/react-query";
import { sessionIdentity, useUserSession } from "@/features/auth/session";
import type { WorkItem } from "@/features/work/api";
import { workProfiles } from "@/features/work/profiles";
import { buildSpacesOptions, type BuildSpace } from "./api";

export function useBuildSpaces(
  project: string,
  options?: { enabled?: boolean; subscribed?: boolean },
) {
  const identity = sessionIdentity(useUserSession());
  return useQuery({ ...buildSpacesOptions(project, identity), ...options });
}

export function canJoinBuildSpace(item: WorkItem) {
  return (
    workProfiles.some((profile) => profile.kind === item.kind) &&
    item.chat_access === "owner" &&
    !!(item.workspace_id || item.specification_path)
  );
}

// Standalone software chats already open in Workspaces. Other profiles
// keep their conversation layout until the owner groups them.
export function isPersonalBuild(item: WorkItem | undefined, grouped = false) {
  return (
    !!item && (grouped || item.kind === "software") && canJoinBuildSpace(item)
  );
}

export function spaceForWork(spaces: BuildSpace[] | undefined, work?: string) {
  return work ? spaces?.find((s) => s.work_ids.includes(work)) : undefined;
}

// The oldest owned thread anchors legacy spaces that span workers. An
// automatic worker follows the owner's Project Agent across replacement.
export function threadWorker(item: WorkItem) {
  return item.automatic_worker ||
    (item.latest_attempt_id && !item.specification_path)
    ? ""
    : item.workspace_id;
}

export function spaceWorker(
  space: BuildSpace,
  items: ReadonlyMap<string, WorkItem>,
) {
  let anchor: WorkItem | undefined;
  for (const id of space.work_ids) {
    const item = items.get(id);
    if (!item) return undefined;
    if (item.chat_access !== "owner") continue;
    if (
      !anchor ||
      item.created_at < anchor.created_at ||
      (item.created_at === anchor.created_at && item.id < anchor.id)
    )
      anchor = item;
  }
  return anchor ? threadWorker(anchor) : undefined;
}

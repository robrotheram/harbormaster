import { useQuery } from "@tanstack/react-query";
import { useUserSession } from "@/features/auth/session";
import type { WorkItem } from "@/features/work/api";
import { workProfiles } from "@/features/work/profiles";
import { buildSpacesOptions, type BuildSpace } from "./api";

export function useBuildSpaces(
  project: string,
  options?: { enabled?: boolean; subscribed?: boolean },
) {
  const session = useUserSession();
  const identity =
    session.status === "authenticated" ? session.user.id : session.status;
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

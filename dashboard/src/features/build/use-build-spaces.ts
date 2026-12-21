import { useQuery } from "@tanstack/react-query";
import { useUserSession } from "@/features/auth/session";
import type { WorkItem } from "@/features/work/api";
import { buildSpacesOptions, type BuildSpace } from "./api";

export function useBuildSpaces(project: string) {
  const session = useUserSession();
  const identity =
    session.status === "authenticated" ? session.user.id : session.status;
  return useQuery(buildSpacesOptions(project, identity));
}

// A workspace name is optional. An existing software chat can open in the
// same views without creating a grouping or starting another run.
export function isPersonalBuild(item: WorkItem | undefined) {
  return (
    item?.kind === "software" &&
    item.chat_access === "owner" &&
    !!(item.workspace_id || item.specification_path)
  );
}

export function spaceForWork(spaces: BuildSpace[] | undefined, work?: string) {
  return work ? spaces?.find((s) => s.work_ids.includes(work)) : undefined;
}

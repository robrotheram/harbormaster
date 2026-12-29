import { request } from "@/shared/http";
import type { WorkItem } from "@/features/work/api";

export type PersonalItem = Pick<
  WorkItem,
  "id" | "project_id" | "state" | "updated_at"
> & {
  title?: string;
  number?: number;
  profile: WorkItem["kind"];
  target: "task" | "conversation" | "workspace" | "review" | "files";
  space_id?: string;
  space_name?: string;
  chat?: { pinned?: boolean; has_request?: boolean };
};

export type DesignConversation = {
  id: string;
  project_id: string;
  title: string;
  pinned?: boolean;
};

export type Action = {
  id: string;
  project_id: string;
  project: string;
  action: string;
  title: string;
  number?: number;
  work?: string;
  view?: "files" | "review";
  feature?: string;
};

export type TodayList = {
  revision: number;
  items: Action[];
};
export const todayApi = {
  work: (signal: AbortSignal) =>
    request<{ items: PersonalItem[]; design_threads?: DesignConversation[] }>(
      "/today/work",
      undefined,
      signal,
    ),
  read: (signal: AbortSignal) =>
    request<TodayList>("/today", undefined, signal),
  move: (move: { revision: number; id: string; before: string | null }) =>
    request<TodayList>("/today/order", move),
};

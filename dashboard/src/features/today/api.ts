import { request } from "@/shared/http";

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
  read: (signal: AbortSignal) =>
    request<TodayList>("/today", undefined, signal),
  move: (move: { revision: number; id: string; before: string | null }) =>
    request<TodayList>("/today/order", move),
};

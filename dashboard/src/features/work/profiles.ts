import type { WorkItem } from "./api";

export const workProfiles = [
  { kind: "software", label: "Software" },
  { kind: "desktop", label: "Desktop App Development" },
  { kind: "data-science", label: "Research / Data Science" },
] as const satisfies readonly { kind: WorkItem["kind"]; label: string }[];

export type WorkProfile = (typeof workProfiles)[number]["kind"];

export const profileNames = {
  software: "Web",
  desktop: "Desktop",
  "data-science": "Research",
} as const;

export function workspaceProfile(item: WorkItem): WorkItem["kind"];
export function workspaceProfile(item?: WorkItem): WorkItem["kind"] | undefined;
export function workspaceProfile(item?: WorkItem) {
  return item?.workspace_profile ?? item?.kind;
}

export function profileName(item: WorkItem) {
  const profile = workspaceProfile(item);
  return profile === "research" || profile === "digest"
    ? profile
    : profileNames[profile];
}

export function agentMessagePlaceholder(kind: WorkItem["kind"]) {
  return kind === "data-science"
    ? "Ask a question about your data or describe a chart…"
    : "Tell the agent what to do next…";
}

export function startsInWorkspace(kind: WorkItem["kind"]) {
  return kind === "desktop" || kind === "data-science";
}

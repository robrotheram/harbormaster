import type { Project } from "@/shared/types";
import type { BoardCard } from "./board-api";
import type { Feature, FeatureBrief } from "./feature-api";
import { teamActivity } from "./team-state";

export const featureTaskLimit = 16;

export type PromotionTask = {
  id: string;
  reference: string;
  title: string;
  unavailable?: string;
  archived: boolean;
  activity?: string;
  services: string[];
};

// Build the shared draft from published board labels and repository signals.
// Private workspace names, instructions, paths and chat titles stay out.
export function promotionTasks(
  project: Project,
  ids: string[],
  cards: BoardCard[],
  features: Feature[],
  viewer: string,
): PromotionTask[] {
  const byID = new Map(
    cards.filter((c) => c.project_id === project.id).map((c) => [c.id, c]),
  );
  const linked = new Set(features.flatMap((f) => f.work_ids));
  return ids.map((id) => {
    const card = byID.get(id);
    const work = card?.work;
    const reference = card?.number ? "#" + card.number : "#" + id.slice(-7);
    const title = card?.title?.trim() || "";
    let unavailable;
    if (!card || !work || work.id !== id || work.project_id !== project.id)
      unavailable = "Task unavailable";
    else if (linked.has(id)) unavailable = "Already linked to a feature";
    else if (
      (work.controller_id && work.controller_id !== viewer) ||
      (work.chat_access && work.chat_access !== "owner")
    )
      unavailable = "Controlled by another developer";
    else if (work.kind !== "software" || work.file_space === "worker")
      unavailable = "Requires a software worktree";
    else if (work.state === "closed" || work.state === "completed")
      unavailable = "Task finished";
    else if (work.workspace_id && !work.latest_attempt_id && !card.revision)
      unavailable = "Send a first message to start this task";
    const repo = card?.source?.repository
      .split("/")
      .at(-1)
      ?.replace(/\.git$/i, "")
      .toLowerCase();
    const signals = new Set(
      work?.approval && work.approval.attempt === work.latest_attempt_id
        ? work.approval.repositories
            ?.filter((r) => "pending" in r && r.pending === true)
            .map((r) => r.name)
        : [],
    );
    const services = (project.repositories ?? [])
      .filter(({ name }) => signals.has(name) || name.toLowerCase() === repo)
      .map((r) => r.name);
    return {
      id,
      reference,
      title,
      services,
      unavailable,
      archived: !!work?.archived || card?.stage === "archived",
      activity: card && work && !unavailable ? teamActivity(card) : undefined,
    };
  });
}

export function workspaceBrief(
  project: Project,
  owner: string,
  tasks: PromotionTask[],
): FeatureBrief {
  const selected = tasks.filter((task) => !task.unavailable);
  const services = [...new Set(selected.flatMap((task) => task.services))];
  if (!services.length && project.repositories?.length === 1)
    services.push(project.repositories[0].name);
  const refs = selected.map((task) => task.reference).join(", ");
  const title =
    selected.find((task) => task.title)?.title ||
    (refs ? (services.join(" and ") || project.name) + " changes " + refs : "");
  const checks = selected.map(({ title, reference }) =>
    title ? reference + " · " + title : reference,
  );
  return {
    title:
      new TextEncoder().encode(title).length <= 256
        ? title
        : "Changes for " + refs,
    example: checks.length
      ? "Verify the selected changes together in one end-to-end test.\n" +
        checks.map((t) => "• " + t).join("\n")
      : "",
    exclusions:
      "Leave unrelated behavior and services outside the edit scope unchanged.",
    owner,
    reviewer: "",
    risk: services.length > 1 ? "shared" : "local",
    services,
    test_services: [],
    contracts: [],
  };
}

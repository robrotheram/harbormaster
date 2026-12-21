import type { BoardCard } from "@/features/delivery/board-api";
import type { Feature } from "@/features/delivery/feature-api";
import {
  featureClosed,
  linkedTasks,
  needsNewCandidate,
  nextAction,
  reviewAction,
} from "@/features/delivery/feature-queue";
import type { WorkItem } from "./api";
import { outputsOnlyFor } from "./thread-context";

function taskAction(
  card: BoardCard,
  personal: boolean,
  viewer?: string,
  feature?: Feature,
) {
  const { work } = card;
  if (work.archived || card.stage === "archived") return;
  const mine = personal && !outputsOnlyFor(work);
  if (work.state === "awaiting_review") {
    // An open review is available to everyone, but belongs in someone's
    // personal queue only for their own work or an explicit assignment.
    if (!mine && (!viewer || work.reviewer_id !== viewer)) return;
    const action = reviewAction(card, viewer, feature);
    if (action === "Review") return "Review changes";
    if (mine && action === "Integrate") return "Integrate changes";
    return;
  }
  if (!mine) return;
  switch (work.state) {
    case "changes_requested":
      return "Address feedback";
    case "failed":
      return "Investigate failure";
    case "unknown":
      return "Check run";
  }
}

export function hubActions(
  features: Feature[],
  cards: ReadonlyMap<string, BoardCard>,
  mine: WorkItem[],
  viewer?: string,
) {
  const tasks = new Map<string, string>();
  const decisions = new Map<string, string>();
  const personal = new Set(mine.map((work) => work.id));
  // The board and work list poll independently. Use the latest execution
  // state, including when an agent finishes before its board card arrives.
  const current = new Map<string, BoardCard>();
  for (const [id, card] of cards) if (card.work?.state) current.set(id, card);
  for (const work of mine) {
    const card = current.get(work.id);
    if (card && Date.parse(card.work.updated_at) > Date.parse(work.updated_at))
      continue;
    current.set(
      work.id,
      card
        ? { ...card, work }
        : {
            id: work.id,
            project_id: work.project_id,
            revision: 0,
            stage: work.state === "awaiting_review" ? "review" : "planned",
            dirty: false,
            attention: false,
            work,
          },
    );
  }

  const linked = new Set<string>();
  for (const feature of features) {
    const siblings = linkedTasks(feature, current);
    for (const card of siblings) linked.add(card.id);
    if (featureClosed(feature)) continue;

    // Accepting one task requires the entire tested candidate to match,
    // even when the latest change was to a different sibling.
    const complete = siblings.length === feature.work_ids?.length;
    const fresh = complete && !needsNewCandidate(feature, siblings);
    for (const card of siblings) {
      if (card.work.state === "awaiting_review" && !fresh) continue;
      const action = taskAction(card, personal.has(card.id), viewer, feature);
      if (action) tasks.set(card.id, action);
    }
    if (viewer === undefined || feature.stage === "draft") continue;
    const next = nextAction(feature, siblings, viewer);
    if (next.actor !== viewer) continue;
    // Failures have their own task action. The dispatcher retries blocked
    // runs automatically, and idle or cancelled tasks can wait.
    if (["Start work", "Resolve task", "Work in progress"].includes(next.label))
      continue;
    if (
      ["Check readiness", "Refresh candidate"].includes(next.label) &&
      !siblings.every(
        ({ work }) =>
          work.state === "awaiting_review" ||
          (work.state === "completed" && work.approval?.integrated_at),
      )
    )
      continue;
    if (!siblings.some((task) => tasks.get(task.id) === next.label))
      decisions.set(feature.id, next.label);
  }
  for (const card of current.values()) {
    if (linked.has(card.id)) continue;
    const action = taskAction(card, personal.has(card.id), viewer);
    if (action) tasks.set(card.id, action);
  }
  return { tasks, features: decisions };
}

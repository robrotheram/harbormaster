import type { BoardCard } from "./board-api";
import { workStatus, workFinished } from "@/features/work/stages";
import { label } from "@/shared/format";
export function teamScope(card: BoardCard) {
  if (workFinished(card.work.state)) return "completed";
  if (["draft", "planned"].includes(card.work.state)) return "planned";
  return "active";
}
export function awaitingIntegration({ work }: BoardCard) {
  return (
    work.state === "awaiting_review" &&
    !!work.approval &&
    work.approval.attempt === work.latest_attempt_id &&
    !work.approval.integrated_at
  );
}

export function teamActivity(card: BoardCard) {
  if (awaitingIntegration(card)) return "Awaiting integration";
  if (["draft", "planned"].includes(card.work.state)) return "Not started";
  if (card.work.state === "in_progress") return "Ready to start";
  return label(workStatus(card.work.state));
}
export type DependencyMode = NonNullable<BoardCard["dependency_modes"]>[string];

export function dependencyMode(card: BoardCard, id: string): DependencyMode {
  return (
    card.dependency_modes?.[id] ??
    (card.require_dependencies ? "decision" : "related")
  );
}

function satisfied(dependency: BoardCard | undefined, mode: DependencyMode) {
  if (!dependency) return false;
  const { work } = dependency;
  const accepted = work.state === "completed" || work.state === "accepted";
  if (mode === "integrated")
    return (
      accepted &&
      work.file_space === "worktree" &&
      ((!!work.approval?.integrated_at &&
        work.approval.attempt === work.latest_attempt_id) ||
        (!!work.provider_integration &&
          work.provider_integration.attempt === work.latest_attempt_id))
    );
  return accepted || awaitingIntegration(dependency);
}

export function blocksStart(
  card: BoardCard,
  cards: ReadonlyMap<string, BoardCard>,
) {
  return (card.dependencies ?? []).some(
    (id) =>
      dependencyMode(card, id) === "decision" &&
      !satisfied(cards.get(id), "decision"),
  );
}

export function pendingDependencies(
  card: BoardCard,
  cards: ReadonlyMap<string, BoardCard>,
) {
  return (card.dependencies || []).filter((id) => {
    // Preserve the advisory warning on older links until a person chooses
    // an explicit mode. Related links never block either action.
    if (card.dependency_modes?.[id] === "related") return false;
    return !satisfied(cards.get(id), dependencyMode(card, id));
  });
}

export function needsAttention(card: BoardCard, pending: number) {
  return (
    !!card.source?.error ||
    (teamScope(card) !== "completed" &&
      (pending > 0 ||
        !card.owner ||
        [
          "awaiting_review",
          "changes_requested",
          "failed",
          "blocked",
          "cancelled",
          "unknown",
        ].includes(card.work.state)))
  );
}

export function taskIsForMember(
  card: BoardCard,
  userId: string,
  email: string,
  reviewRequested = !awaitingIntegration(card),
) {
  return (
    !!userId &&
    teamScope(card) !== "completed" &&
    (card.owner_id === userId ||
      (!card.owner_id && assigneeKey(card) === email.toLowerCase()) ||
      card.work.controller_id === userId ||
      (reviewRequested &&
        card.work.state === "awaiting_review" &&
        card.work.reviewer_id === userId))
  );
}

export function inTaskScope(card: BoardCard, scope: string) {
  return scope === "open"
    ? teamScope(card) !== "completed"
    : teamScope(card) === scope;
}
export function assigneeKey(card: BoardCard) {
  return card.owner?.trim().toLowerCase() || "unassigned";
}

export function activityTone(card: BoardCard) {
  const state = card.work.state;
  if (["failed", "unknown"].includes(state)) return "failed";
  if (
    [
      "awaiting_review",
      "changes_requested",
      "blocked",
      "cancel_requested",
    ].includes(state)
  )
    return "attention";
  if (workFinished(state)) return "completed";
  if (["running", "submitting", "dispatching", "queued"].includes(state))
    return "active";
  if (state === "in_progress") return "ready";
  return "planned";
}

import type { BoardCard } from "./board-api";
import type { Feature } from "./feature-api";
import { awaitingIntegration, teamActivity } from "./team-state";
import { label } from "@/shared/format";

export function reviewRoute(card: BoardCard) {
  const { work } = card;
  if (work.state !== "awaiting_review") return { work: card.id };
  const view = work.file_space === "worktree" ? "review" : "files";
  return { work: card.id, view } as const;
}

// Keep in sync with store.Feature.AllowsDirectReview. A requested test has
// its own lifecycle, independent of any checks reported by a Git provider.
export function allowsDirectReview(feature: Feature) {
  return (
    feature.review_policy !== "provider" &&
    feature.risk === "local" &&
    !feature.reviewer &&
    feature.stage === "building"
  );
}

// Integration of a sibling can preserve the feature's test result while
// changing the Main revision that a task's reviewer needs to approve.
export function currentApproval(card: BoardCard, feature?: Feature) {
  if (feature?.review_policy === "provider") return false;
  if (!awaitingIntegration(card)) return false;
  if (!feature || allowsDirectReview(feature)) return true;
  const versions = feature.current_versions ?? feature.snapshot?.versions;
  return (
    feature.stage === "accepted" &&
    !needsNewCandidate(feature, [card]) &&
    !!versions?.[card.id] &&
    versions[card.id] === card.work.approval?.version
  );
}

export function reviewActivity(card: BoardCard, feature?: Feature) {
  if (
    feature &&
    !allowsDirectReview(feature) &&
    card.work.state === "awaiting_review"
  ) {
    if (needsNewCandidate(feature, [card]))
      return featureStatus(feature, [card]);
    if (feature.stage === "testing") return "Awaiting feature test";
    if (feature.stage === "changes_requested") return "Changes requested";
    if (feature.review_policy === "provider") return "Provider review";
    if (awaitingIntegration(card) && !currentApproval(card, feature))
      return feature.stage === "accepted"
        ? "Awaiting review"
        : "Awaiting feature test";
  }
  return teamActivity(card);
}

export function reviewAction(
  card: BoardCard,
  viewer?: string,
  feature?: Feature,
) {
  const { state, controller_id, reviewer_id } = card.work;
  if (state === "awaiting_review") {
    if (
      feature &&
      !allowsDirectReview(feature) &&
      (feature.stage !== "accepted" || needsNewCandidate(feature, [card]))
    ) {
      return "View review";
    }
    if (feature?.review_policy === "provider") return "View review";
    if (currentApproval(card, feature))
      return !controller_id || controller_id === viewer
        ? "Integrate"
        : "View review";
    return !reviewer_id || reviewer_id === viewer ? "Review" : "View review";
  }
  if (
    state === "changes_requested" &&
    controller_id &&
    controller_id === viewer
  )
    return "Revise";
  return "Open thread";
}

export function featureClosed(feature: Feature) {
  return feature.stage === "verified" || feature.stage === "abandoned";
}

export function integratedTask(feature: Feature, { work }: BoardCard) {
  const receipt = work.provider_integration;
  return (
    work.state === "completed" &&
    !!work.latest_attempt_id &&
    ((!!work.approval?.integrated_at &&
      work.approval.attempt === work.latest_attempt_id) ||
      (receipt?.feature_id === feature.id &&
        receipt.attempt === work.latest_attempt_id))
  );
}

// The server also checks the combined tree against Main. Local task updates
// can arrive before the next feature poll.
export function needsNewCandidate(feature: Feature, tasks: BoardCard[]) {
  const snapshot = feature.snapshot;
  if (!["testing", "accepted"].includes(feature.stage)) return false;
  if (feature.freshness || !snapshot) return true;
  return tasks.some(
    (task) =>
      snapshot.attempts[task.id] !== task.work.latest_attempt_id ||
      (task.work.state !== "awaiting_review" && !integratedTask(feature, task)),
  );
}

export function featureStatus(feature: Feature, tasks: BoardCard[] = []) {
  if (feature.freshness === "conflict") return "Merge conflict";
  if (feature.freshness === "unavailable") return "Check unavailable";
  if (
    tasks.some((t) => t.work.state === "changes_requested") &&
    !featureClosed(feature)
  )
    return "Changes requested";
  if (needsNewCandidate(feature, tasks)) return "Retest needed";
  return label(feature.stage);
}

// A task update doesn't restart a tester's wait. Use the time of the
// handoff for an outstanding human request, even if its files were viewed.
export function requestedAt(feature: Feature, tasks: BoardCard[]) {
  if (needsNewCandidate(feature, tasks)) return;
  const event =
    feature.stage === "testing"
      ? "ready"
      : feature.stage === "changes_requested"
        ? "fail"
        : undefined;
  if (!event) return;
  return (
    feature.history.findLast(
      (e) => e.action === event && e.brief === feature.brief,
    )?.at || feature.updated_at
  );
}

export function linkedTasks(
  feature: Feature,
  cards: ReadonlyMap<string, BoardCard>,
) {
  return (feature.work_ids || []).flatMap((id) => cards.get(id) || []);
}

export function needsTester(feature: Feature, tasks: BoardCard[]) {
  return (
    feature.risk !== "local" &&
    ["draft", "building", "changes_requested"].includes(feature.stage) &&
    (!feature.reviewer ||
      feature.reviewer === feature.owner ||
      tasks.some(
        (task) =>
          !integratedTask(feature, task) &&
          task.work.controller_id === feature.reviewer,
      ))
  );
}

function nextReviewAction(
  feature: Feature,
  tasks: BoardCard[],
  viewer?: string,
) {
  const owner = feature.owner;
  const waiting = tasks.filter(({ work }) => work.state === "awaiting_review");
  const approved = (task: BoardCard) => currentApproval(task, feature);
  const reviewerFor = (task: BoardCard) =>
    task.work.reviewer_id || task.work.controller_id || owner;
  const pending =
    waiting.find(
      (task) =>
        viewer &&
        (approved(task)
          ? (task.work.controller_id || owner) === viewer
          : reviewerFor(task) === viewer),
    ) || waiting[0];
  if (pending) {
    if (approved(pending))
      return {
        label: "Integrate changes",
        actor: pending.work.controller_id || owner,
      };
    return {
      label: "Review changes",
      actor: reviewerFor(pending),
    };
  }
  return {
    label:
      tasks.length && tasks.every((task) => integratedTask(feature, task))
        ? "Confirm integration"
        : "Check linked tasks",
    actor: owner,
  };
}

export function nextAction(
  feature: Feature,
  tasks: BoardCard[],
  viewer?: string,
) {
  const { owner, reviewer, stage } = feature;
  if (!featureClosed(feature) && feature.work_ids?.length > tasks.length)
    return { label: "Check linked tasks", actor: owner };
  if (!featureClosed(feature)) {
    const returned = tasks.filter((t) => t.work.state === "changes_requested");
    const correction =
      returned.find((t) => viewer && t.work.controller_id === viewer) ||
      returned[0];
    if (correction)
      return {
        label: "Address feedback",
        actor: correction.work.controller_id || owner,
      };
  }
  if (feature.freshness === "conflict")
    return { label: "Resolve conflict", actor: owner };
  if (feature.freshness === "unavailable")
    return { label: "Check candidate", actor: owner };
  if (needsNewCandidate(feature, tasks))
    return { label: "Refresh candidate", actor: owner };
  if (needsTester(feature, tasks))
    return { label: "Choose tester", actor: owner };
  switch (stage) {
    case "draft":
      return { label: "Plan work", actor: owner };
    case "building": {
      const waiting = tasks.filter(({ work }) =>
        [
          "failed",
          "blocked",
          "cancelled",
          "changes_requested",
          "closed",
          "planned",
          "draft",
          "in_progress",
        ].includes(work.state),
      );
      const task =
        waiting.find((t) => viewer && t.work.controller_id === viewer) ||
        waiting[0];
      if (task) {
        if (task.work.state === "closed")
          return { label: "Replan work", actor: owner };
        return {
          label: task.work.latest_attempt_id ? "Resolve task" : "Start work",
          actor: task.work.controller_id || owner,
        };
      }
      if (
        tasks.some(({ work }) =>
          [
            "running",
            "submitting",
            "dispatching",
            "queued",
            "cancel_requested",
          ].includes(work.state),
        )
      )
        return { label: "Work in progress", actor: "" };
      if (allowsDirectReview(feature))
        return nextReviewAction(feature, tasks, viewer);
      return { label: "Check readiness", actor: owner };
    }
    case "testing":
      if (feature.changed_services?.some((s) => !feature.services.includes(s)))
        return { label: "Review scope", actor: owner };
      return {
        label: "Test the example",
        actor: reviewer || (feature.risk === "local" ? owner : ""),
      };
    case "changes_requested":
      return {
        label: "Address feedback",
        actor:
          viewer &&
          tasks.some(
            (t) =>
              t.work.controller_id === viewer &&
              t.work.state === "awaiting_review",
          )
            ? viewer
            : owner,
      };
    case "accepted": {
      if (
        feature.review_policy === "provider" &&
        tasks.some((t) => t.work.state === "awaiting_review")
      )
        return { label: "Check linked reviews", actor: owner };
      return nextReviewAction(feature, tasks, viewer);
    }
    case "integrated":
      return { label: "Record release", actor: owner };
    case "released":
      return { label: "Verify release", actor: owner };
    case "verified":
      return { label: "Verified", actor: "" };
    case "abandoned":
      return { label: "Abandoned", actor: "" };
  }
}

// Use the complete open project when detecting overlaps. Filtering out another
// person's row must not hide a shared API or an unexpected service change.
export function overlaps(features: Feature[]) {
  const services = new Map<string, Feature[]>();
  const contracts = new Map<string, Feature[]>();
  for (const feature of features) {
    if (
      featureClosed(feature) ||
      feature.stage === "integrated" ||
      feature.stage === "released"
    )
      continue;
    for (const service of new Set([
      ...(feature.services || []),
      ...(feature.changed_services || []),
    ])) {
      const rows = services.get(service) || [];
      rows.push(feature);
      services.set(service, rows);
    }
    for (const contract of new Set(feature.contracts || [])) {
      const rows = contracts.get(contract) || [];
      rows.push(feature);
      contracts.set(contract, rows);
    }
  }
  return { services, contracts };
}

export function serviceState(feature: Feature, name: string) {
  const planned = feature.services?.includes(name);
  if (feature.changed_services?.includes(name))
    return planned ? "Changed" : "Unplanned";
  if (planned) return "Edit";
  return feature.test_services?.includes(name) ? "Test" : "";
}

export function updatedAgo(value: string) {
  const minutes = Math.floor((Date.now() - Date.parse(value)) / 60_000);
  if (!Number.isFinite(minutes)) return "Unknown";
  if (minutes < 1) return "Just now";
  if (minutes < 60) return minutes + "m ago";
  if (minutes < 1440) return Math.floor(minutes / 60) + "h ago";
  return Math.floor(minutes / 1440) + "d ago";
}

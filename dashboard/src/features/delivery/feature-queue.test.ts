import { expect, it } from "vitest";
import type { BoardCard } from "./board-api";
import type { Feature } from "./feature-api";
import {
  needsNewCandidate,
  featureStatus,
  requestedAt,
  nextAction,
  overlaps,
  serviceState,
  reviewAction,
  reviewActivity,
} from "./feature-queue";

const feature: Feature = {
  id: "cancellation",
  project_id: "shop",
  revision: 4,
  brief: 1,
  stage: "accepted",
  updated_at: "2026-12-01",
  history: [],
  title: "Cancel order",
  example: "Retry safely",
  owner: "maya",
  reviewer: "sam",
  risk: "shared",
  services: ["Orders", "Billing"],
  test_services: ["Mail"],
  contracts: ["OrderStatus.v1"],
  changed_services: ["Orders", "Stock"],
  work_ids: ["orders", "refunds"],
  snapshot: {
    brief: 1,
    number: 1,
    test_plan: "Cancel twice",
    repositories: [],
    attempts: { orders: "a", refunds: "b" },
    versions: { orders: "v1", refunds: "v2" },
  },
};
function task(id: string, attempt: string, controller: string) {
  return {
    id,
    work: {
      state: "awaiting_review",
      file_space: "worktree",
      latest_attempt_id: attempt,
      controller_id: controller,
    },
  } as BoardCard;
}

it("routes approved work to its controller and keeps the next task visible after a partial integration", () => {
  const orders = task("orders", "a", "maya");
  const billing = task("refunds", "b", "ali");
  const tasks = [orders, billing];
  billing.work.reviewer_id = "priya";
  expect(nextAction(feature, tasks, "priya").actor).toBe("priya");
  expect(nextAction(feature, tasks, "sam").actor).toBe("maya");
  billing.work.approval = {
    attempt: "b",
    version: "v2",
    reviewer: "priya",
    at: "2026-12-01",
  };
  expect(reviewAction(billing, "ali")).toBe("Integrate");
  expect(reviewAction(billing, "priya")).toBe("View review");
  expect(nextAction(feature, tasks, "ali")).toEqual({
    label: "Integrate changes",
    actor: "ali",
  });
  billing.work.state = "completed";
  billing.work.approval.integrated_at = "2026-12-02";
  expect(nextAction(feature, tasks)).toEqual({
    label: "Review changes",
    actor: "maya",
  });
  orders.work.state = "changes_requested";
  expect(nextAction(feature, tasks)).toEqual({
    label: "Address feedback",
    actor: "maya",
  });
  orders.work.state = "awaiting_review";
  expect(needsNewCandidate(feature, tasks)).toBe(false);
  orders.work.latest_attempt_id = "new";
  expect(needsNewCandidate(feature, tasks)).toBe(true);
});

it("distinguishes a conflicting checkout from a clean change in Main before integration", () => {
  const orders = task("orders", "a", "maya");
  const billing = task("refunds", "b", "ali");
  const cards = [orders, billing];
  orders.work.approval = {
    attempt: "a",
    version: "v1",
    reviewer: "sam",
    at: "2026-12-01",
  };
  const conflict: Feature = {
    ...feature,
    freshness: "conflict",
    conflicts: ["Orders/policy.ts"],
  };
  const stale: Feature = {
    ...feature,
    freshness: "stale",
    main_changes: [{ name: "Orders", before: "old", after: "new" }],
  };
  expect(featureStatus(conflict, cards)).toBe("Merge conflict");
  expect(featureStatus(stale, cards)).toBe("Retest needed");
  expect(nextAction(conflict, cards)).toEqual({
    label: "Resolve conflict",
    actor: "maya",
  });
  expect(nextAction(stale, cards)).toEqual({
    label: "Refresh candidate",
    actor: "maya",
  });
  expect(reviewAction(orders, "maya", stale)).toBe("View review");
  expect(
    nextAction({ ...feature, freshness: "unavailable" }, cards).label,
  ).toBe("Check candidate");
  const rechecked = {
    ...feature,
    current_versions: { orders: "v3", refunds: "v2" },
  };
  expect(nextAction(rechecked, cards, "maya").label).toBe("Review changes");
  expect(reviewAction(orders, "maya", rechecked)).toBe("Review");
  expect(reviewActivity(orders, rechecked)).toBe("Awaiting review");
  orders.work.approval.version = "v3";
  expect(reviewAction(orders, "maya", rechecked)).toBe("Integrate");
  expect(nextAction(rechecked, cards, "maya").label).toBe("Integrate changes");
});

it("keeps the test request time and routes corrections to the controller", () => {
  const tasks = [task("orders", "a", "jo"), task("refunds", "b", "ali")];
  tasks[0].work.updated_at = "2026-12-15";
  const pending: Feature = {
    ...feature,
    stage: "testing",
    history: [{ action: "ready", brief: 1, actor: "maya", at: "2026-12-02" }],
  };
  expect(requestedAt(pending, tasks)).toBe("2026-12-02");
  const rejected: Feature = { ...pending, stage: "changes_requested" };
  expect(nextAction(rejected, tasks, "jo")).toEqual({
    label: "Address feedback",
    actor: "jo",
  });
  expect(nextAction(rejected, tasks, "maya").actor).toBe("maya");
  tasks[0].work.state = "changes_requested";
  expect(nextAction({ ...feature, stage: "building" }, tasks, "jo").actor).toBe(
    "jo",
  );
  expect(featureStatus(feature, tasks)).toBe("Changes requested");
});

it("keeps the named tester out of the queue until a person requests a test", () => {
  const order = task("orders", "a", "maya");
  const billing = task("refunds", "b", "ali");
  const tasks = [order, billing];
  const pending = { ...feature, stage: "building" as const };
  expect(nextAction(pending, tasks, "sam").actor).toBe("maya");
  expect(nextAction({ ...pending, stage: "testing" }, tasks)).toEqual({
    label: "Review scope",
    actor: "maya",
  });
  expect(
    nextAction(
      { ...pending, stage: "testing", changed_services: ["Orders"] },
      tasks,
    ).actor,
  ).toBe("sam");
  expect(nextAction({ ...pending, reviewer: "ali" }, tasks)).toEqual({
    label: "Choose tester",
    actor: "maya",
  });
  expect(
    nextAction({ ...pending, stage: "changes_requested" }, tasks).actor,
  ).toBe("maya");
  billing.work.state = "running";
  expect(nextAction(pending, tasks).actor).toBe("");
  order.work.state = "failed";
  expect(nextAction(pending, tasks).actor).toBe("maya");
});

it("flags overlapping edits across active features without treating compatibility tests as edits", () => {
  const other = {
    ...feature,
    id: "shipping",
    services: ["Stock", "Mail"],
    changed_services: [],
  };
  const released = { ...feature, id: "other", stage: "released" as const };
  const result = overlaps([feature, other, released]);
  expect(result.services.get("Stock")).toEqual([feature, other]);
  expect(result.services.get("Mail")).toEqual([other]);
  expect(result.contracts.get("OrderStatus.v1")).toEqual([feature, other]);
  expect(serviceState(feature, "Orders")).toBe("Changed");
  expect(serviceState(feature, "Stock")).toBe("Unplanned");
  expect(serviceState(feature, "Mail")).toBe("Test");
  expect(serviceState(feature, "Billing")).toBe("Edit");
});

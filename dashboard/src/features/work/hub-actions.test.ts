import { expect, it } from "vitest";
import type { BoardCard } from "@/features/delivery/board-api";
import type { Feature } from "@/features/delivery/feature-api";
import type { WorkItem } from "./api";
import { hubActions } from "./hub-actions";

const work = (id: string, fields: Partial<WorkItem> = {}) =>
  ({
    id,
    state: "awaiting_review",
    controller_id: "maya",
    chat_access: "owner",
    latest_attempt_id: id + "-run",
    updated_at: "2026-12-10",
    ...fields,
  }) as WorkItem;
const board = (...items: WorkItem[]) =>
  new Map(items.map((w) => [w.id, { id: w.id, work: w } as BoardCard]));
const feature: Feature = {
  id: "checkout",
  project_id: "shop",
  revision: 5,
  brief: 1,
  updated_at: "2026-12-10",
  title: "Guest checkout",
  example: "Pay without an account",
  services: ["Orders", "Payments"],
  test_services: [],
  contracts: [],
  history: [],
  owner: "maya",
  reviewer: "sam",
  risk: "shared",
  stage: "accepted",
  work_ids: ["orders", "payments"],
  snapshot: {
    brief: 1,
    number: 1,
    repositories: [],
    test_plan: "Check out as guest",
    versions: { orders: "v1", payments: "v2" },
    attempts: { orders: "orders-run", payments: "payments-run" },
  },
};

it("surfaces actionable personal runs without a board card and skips idle work or retries", () => {
  const mine = [
    "draft",
    "in_progress",
    "queued",
    "dispatching",
    "running",
    "cancelled",
    "completed",
    "awaiting_review",
    "changes_requested",
    "failed",
    "blocked",
  ].map((state) => work(state, { state }));
  mine.push(
    work("retry", { state: "blocked", error_code: "QUEUE_FULL" }),
    work("old", { state: "failed", archived: true }),
    work("waiting", { reviewer_id: "ali" }),
  );
  expect(hubActions([], board(), mine, "maya").tasks).toEqual(
    new Map([
      ["awaiting_review", "Review changes"],
      ["changes_requested", "Address feedback"],
      ["failed", "Investigate failure"],
    ]),
  );
});

it("includes only explicitly assigned reviews of shared output", () => {
  const other = { chat_access: "outputs", controller_id: "ali" } as const;
  const cards = board(
    work("open", other),
    work("mine", { ...other, reviewer_id: "maya" }),
    work("other", { ...other, reviewer_id: "sam" }),
    work("run", { ...other, reviewer_id: "maya", state: "failed" }),
  );
  expect(hubActions([], cards, [], "maya").tasks).toEqual(
    new Map([["mine", "Review changes"]]),
  );
  expect(hubActions([], cards, []).tasks.size).toBe(0);
});

it("distinguishes a local owner from a pending roster and keeps stale candidates with the owner", () => {
  const local: Feature = {
    ...feature,
    stage: "testing",
    risk: "local",
    owner: "",
    reviewer: "",
  };
  const cards = board(work("orders"), work("payments"));
  expect(hubActions([local], cards, []).features.size).toBe(0);
  expect(hubActions([local], cards, [], "").features.get("checkout")).toBe(
    "Test the example",
  );
  const conflict: Feature = {
    ...feature,
    stage: "testing",
    freshness: "conflict",
  };
  expect(
    hubActions([conflict], cards, [], "maya").features.get("checkout"),
  ).toBe("Resolve conflict");
  expect(hubActions([conflict], cards, [], "sam").features.size).toBe(0);
});

it("routes the whole candidate to its tester before any child review", () => {
  const orders = work("orders");
  const cards = board(orders, work("payments", { reviewer_id: "sam" }));
  const testing: Feature = { ...feature, stage: "testing" };
  expect(hubActions([testing], cards, [orders], "maya")).toEqual({
    tasks: new Map(),
    features: new Map(),
  });
  expect(hubActions([testing], cards, [], "sam")).toEqual({
    tasks: new Map(),
    features: new Map([["checkout", "Test the example"]]),
  });
  expect(
    hubActions(
      [{ ...testing, stage: "building" }],
      cards,
      [orders],
      "maya",
    ).features.get("checkout"),
  ).toBe("Check readiness");
});

it("separates task reviewers from integrators and avoids duplicate feature decisions", () => {
  const orders = work("orders", {
    reviewer_id: "sam",
    approval: {
      attempt: "orders-run",
      version: "v1",
      reviewer: "sam",
      at: "2026-12-10",
    },
  });
  const payments = work("payments", {
    controller_id: "ali",
    reviewer_id: "maya",
    chat_access: "outputs",
  });
  const cards = board(orders, payments);
  expect(hubActions([feature], cards, [orders], "maya")).toEqual({
    tasks: new Map([
      ["orders", "Integrate changes"],
      ["payments", "Review changes"],
    ]),
    features: new Map(),
  });
  expect(hubActions([feature], cards, [], "sam").tasks.size).toBe(0);
  const revised = {
    ...feature,
    current_versions: { orders: "v3", payments: "v2" },
  };
  expect(hubActions([revised], cards, [], "sam").tasks.get("orders")).toBe(
    "Review changes",
  );
});

it("withholds sibling reviews when the newer work list or board invalidates the test", () => {
  const orders = work("orders");
  const payments = work("payments");
  const changed = work("payments", {
    latest_attempt_id: "revised",
    updated_at: "2026-12-11",
  });
  for (const [a, b] of [
    [payments, changed],
    [changed, payments],
  ]) {
    const cards = board(orders, a);
    expect(hubActions([feature], cards, [orders, b], "maya")).toEqual({
      tasks: new Map(),
      features: new Map([["checkout", "Refresh candidate"]]),
    });
    expect(cards.get("payments")?.work).toBe(a);
  }
  const missing = board(orders);
  missing.set("payments", { id: "payments" } as BoardCard);
  expect(hubActions([feature], missing, [orders], "maya")).toEqual({
    tasks: new Map(),
    features: new Map([["checkout", "Check linked tasks"]]),
  });
});

it("keeps work in progress quiet and sends feedback to the right controller once", () => {
  const orders = work("orders", { controller_id: "ali" });
  const building: Feature = { ...feature, stage: "building" };
  for (const state of ["running", "draft", "cancelled", "changes_requested"]) {
    const payments = work("payments", { state });
    const result = hubActions(
      [building],
      board(orders, payments),
      [payments],
      "maya",
    );
    expect(result.features.size).toBe(0);
    expect(result.tasks.get("payments")).toBe(
      state === "changes_requested" ? "Address feedback" : undefined,
    );
  }
});

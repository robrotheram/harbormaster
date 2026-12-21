import { expect, it } from "vitest";
import type { Feature } from "@/features/delivery/feature-api";
import type { WorkItem, Attempt } from "./api";
import { correctionDraft, correctionFeedback } from "./correction-actions";
import { canCorrectCheckout } from "./responsibility";

const dates = { created_at: "2026-12-01", updated_at: "2026-12-01" };
const item: WorkItem = {
  ...dates,
  id: "notify",
  project_id: "shop",
  workspace_id: "ws",
  controller_id: "maya",
  file_space: "worktree",
  kind: "software",
  state: "changes_requested",
  latest_attempt_id: "a",
  specification_path: "request.md",
  specification_digest: "digest",
};
const attempt: Attempt = {
  ...dates,
  id: "a",
  workspace_id: "ws",
  work_item_id: "notify",
  state: "awaiting_review",
  review_state: "changes_requested",
  review_feedback: "Bundle the emails.",
};

it("keeps existing instructions and adds the requested change just once", () => {
  const feedback = correctionFeedback(item, attempt)!;
  const draft = correctionDraft("Keep the queue.", feedback);
  expect(draft).toMatch(/^Keep the queue\./);
  expect(draft).toContain(attempt.review_feedback);
  expect(correctionDraft(draft, feedback)).toBe(draft);
  expect(correctionFeedback(item, { ...attempt, id: "old" })).toBeUndefined();
  // An in-place correction sends the same attempt back for review.
  expect(
    correctionFeedback({ ...item, state: "awaiting_review" }, attempt),
  ).toBeUndefined();
});

it("drafts only the current failed example for the linked checkout", () => {
  const work = { ...item, state: "awaiting_review" };
  const feature: Feature = {
    id: "shipment",
    project_id: "shop",
    title: "Notify customers",
    example: "Send one email for two shipments.",
    owner: "maya",
    services: ["orders"],
    test_services: [],
    contracts: [],
    risk: "local",
    work_ids: [item.id],
    updated_at: dates.updated_at,
    stage: "changes_requested",
    revision: 9,
    brief: 2,
    snapshot: {
      number: 3,
      brief: 2,
      versions: {},
      attempts: { notify: "a" },
      repositories: [],
      test_plan: "Ship twice",
    },
    history: [
      {
        action: "fail",
        actor: "jo",
        at: dates.updated_at,
        brief: 2,
        candidate: 3,
        note: "Still two emails",
      },
      {
        action: "decision",
        actor: "maya",
        at: dates.updated_at,
        brief: 2,
        note: "Keep SMTP",
      },
    ],
  };
  const draft = correctionDraft(
    "",
    correctionFeedback(work, attempt, feature)!,
  );
  expect(draft).toContain(feature.example);
  expect(draft).toContain("Still two emails");
  expect(draft).not.toContain(attempt.review_feedback);
  for (const change of [
    { brief: 3 },
    { snapshot: { ...feature.snapshot!, number: 4 } },
    { snapshot: { ...feature.snapshot!, attempts: { notify: "old" } } },
    { work_ids: [] },
  ]) {
    expect(
      correctionFeedback(work, attempt, { ...feature, ...change }),
    ).toBeUndefined();
  }
});

it("reserves file corrections for the controller or an unassigned local operator", () => {
  const controller = { items: [], user_id: "maya", can_manage: false };
  const operator = { items: [], user_id: "", can_manage: true };
  expect(canCorrectCheckout(item, controller)).toBe(true);
  expect(canCorrectCheckout(item, { ...operator, user_id: "jo" })).toBe(false);
  expect(canCorrectCheckout(item, operator)).toBe(false);
  expect(canCorrectCheckout({ ...item, controller_id: "" }, operator)).toBe(
    true,
  );
  expect(canCorrectCheckout({ ...item, state: "running" }, controller)).toBe(
    false,
  );
});

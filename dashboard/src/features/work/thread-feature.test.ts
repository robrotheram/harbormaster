import { expect, it } from "vitest";
import type { Feature, FeatureBrief } from "@/features/delivery/feature-api";
import { briefText, firstBrief } from "./thread-feature";

const original: FeatureBrief = {
  title: "Cancel an order",
  owner: "maya",
  risk: "shared",
  example: "Refund exactly once.",
  services: ["Orders", "Billing"],
  test_services: ["Stock"],
  contracts: ["OrderStatusChanged.v1"],
};
const feature: Feature = {
  ...original,
  id: "cancel",
  project_id: "shop",
  work_ids: ["refund"],
  updated_at: "2026-12-02",
  stage: "building",
  revision: 5,
  brief: 2,
  briefs: [original],
  title: "Retry a cancellation",
  example: "Retry after a timeout. Only one refund reaches the customer.",
  exclusions: "No partial refunds.",
  history: [
    {
      action: "decision",
      actor: "maya",
      at: "2026-12-01",
      brief: 1,
      note: "Keep the event compatible.",
    },
    {
      action: "fail",
      actor: "sam",
      at: "2026-12-01",
      brief: 1,
      note: "Earlier test evidence",
    },
  ],
};

it("recognizes a dispatched brief after a rename and ignores unrelated headings", () => {
  const request =
    "# Implement retries\n\n## Feature brief 1 · Cancel an order\n\nExpected behavior\nRefund exactly once.\n\nOut of scope\n";
  expect(firstBrief(feature, request)).toBe(1);
  expect(firstBrief(feature, request.replace("once", "twice"))).toBeUndefined();
  expect(
    firstBrief(feature, "## Feature brief 1 · Cancel an order"),
  ).toBeUndefined();
  expect(firstBrief(feature)).toBeUndefined();
});

it("copies the current example, service scope and decisions without previous evidence", () => {
  const text = briefText(feature);
  expect(text).toContain("Feature brief 2 · Retry a cancellation");
  expect(text).toContain(feature.example);
  expect(text).toContain("No partial refunds.");
  expect(text).toContain("Services to edit\nOrders, Billing");
  expect(text).toContain("Test only\nStock");
  expect(text).toContain("OrderStatusChanged.v1");
  expect(text).toContain("Keep the event compatible.");
  expect(text).not.toContain(original.example);
  expect(text).not.toContain("Earlier test evidence");
});

it("recognizes a workspace launch without explicit exclusions after the brief changes", () => {
  const before = { ...feature, ...original, brief: 1, exclusions: undefined };
  expect(firstBrief(feature, "Implement retries\n\n" + briefText(before))).toBe(
    1,
  );
});

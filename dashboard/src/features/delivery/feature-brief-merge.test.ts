import { expect, it } from "vitest";
import type { FeatureBrief } from "./feature-api";
import { mergeBrief } from "./feature-brief-merge";

const base: FeatureBrief = {
  title: "Shipment alerts",
  example: "Notify the buyer.",
  risk: "local",
  owner: "maya",
  services: ["orders"],
  test_services: [],
  contracts: [],
};

it("applies a draft example on top of a teammate's title without mutating either", () => {
  const mine = { ...base, example: "One email for two shipments." };
  const latest = { ...base, title: "Group shipment alerts" };
  const { merged, ready } = mergeBrief(base, mine, latest, {}, false);
  expect(ready).toBe(true);
  expect(merged).toEqual({ ...latest, example: mine.example });
  expect(latest.example).toBe(base.example);
  expect(mine.title).toBe(base.title);
});

it("requires choices for overlapping edits and keeps related values together", () => {
  const mine = {
    ...base,
    test_services: ["mail"],
    design: "First",
    design_revision: 1,
  };
  const latest = {
    ...base,
    services: ["mail"],
    design: "Second",
    design_revision: 2,
  };
  expect(mergeBrief(base, mine, latest, {}, true).ready).toBe(false);
  const result = mergeBrief(
    base,
    mine,
    latest,
    { services: "mine", design: "latest" },
    true,
  );
  expect(result.ready).toBe(true);
  expect(result.merged).toEqual({
    ...mine,
    design: "Second",
    design_revision: 2,
  });
});

it("honors the latest risk and tester restrictions when reapplying an older draft", () => {
  const mine: FeatureBrief = { ...base, reviewer: "jo", risk: "shared" };
  const latest: FeatureBrief = { ...base, reviewer: "sam", risk: "critical" };
  expect(
    mergeBrief(base, mine, latest, { risk: "mine", reviewer: "mine" }, false)
      .ready,
  ).toBe(false);
  const result = mergeBrief(
    base,
    mine,
    latest,
    { risk: "latest", reviewer: "latest" },
    false,
  );
  expect(result.ready).toBe(true);
  expect(result.merged).toEqual(latest);
});

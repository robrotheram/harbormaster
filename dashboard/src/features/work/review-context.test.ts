import { describe, expect, it } from "vitest";
import {
  featureReviewHold,
  reportedPaths,
  reviewSuggestions,
  type Thread,
} from "./review-context";
import type { Feature } from "../delivery/feature-api";

describe("review handoff", () => {
  const files = [
    "src/server.ts",
    "tests/server.ts",
    "Cargo.toml",
    "docs/test plan.md",
  ].map((path) => ({ path }));
  it("matches paths in report order and skips ambiguous names and unrelated paths", () => {
    expect(
      reportedPaths(
        files,
        "server.ts and missing.ts. Changed Cargo.toml, `./docs/test plan.md` and `src/server.ts:52`. See Cargo.toml.",
      ),
    ).toEqual(["Cargo.toml", "docs/test plan.md", "src/server.ts"]);
  });
  it("suggests current comments and flags older unresolved blockers", () => {
    const note: Thread = {
      id: "note",
      attempt: "run",
      path: "src/server.ts",
      version: "a",
      line: { start: 4, end: 6, side: "before" },
      messages: [{ author: "operator", text: "Keep the check", at: "" }],
    };
    expect(
      reviewSuggestions(
        [
          note,
          { ...note, resolved_by: "operator" },
          { ...note, version: "b" },
          { ...note, version: "b", path: undefined, line: undefined },
          { ...note, path: "missing.ts" },
          { ...note, attempt: "older" },
          { ...note, path: undefined, line: undefined, version: undefined },
        ],
        "run",
        "a",
        files,
      ),
    ).toEqual(["src/server.ts · Old L4–6 — Keep the check", "Keep the check"]);
    expect(
      reviewSuggestions(
        [
          { ...note, blocking: true },
          { ...note, blocking: true, resolved_by: "operator" },
          note,
        ],
        "later",
        "b",
        [],
      ),
    ).toEqual(["Earlier revision · src/server.ts · Old L4–6 — Keep the check"]);
  });
});

describe("tested revision in task review", () => {
  const linked: Feature = {
    id: "one",
    project_id: "shop",
    revision: 4,
    brief: 1,
    updated_at: "2026-12-19",
    history: [],
    title: "Split shipment",
    example: "Notify once",
    owner: "maya",
    reviewer: "sam",
    risk: "shared",
    services: ["Orders"],
    test_services: ["Mail"],
    contracts: [],
    work_ids: ["task"],
    stage: "accepted",
    snapshot: {
      brief: 1,
      number: 1,
      test_plan: "Dispatch two shipments together",
      repositories: [],
      attempts: { task: "attempt" },
      versions: { task: "original" },
    },
  };
  it("allows local review until someone requests a feature test", () => {
    const direct: Feature = {
      ...linked,
      stage: "building",
      risk: "local",
      reviewer: "",
      snapshot: undefined,
    };
    const hold = (overrides: Partial<Feature>) =>
      featureReviewHold(
        { ...direct, ...overrides },
        "task",
        "attempt",
        "original",
      );
    expect(hold({})).toBeUndefined();
    expect(hold({ review_policy: "ci" })).toBeUndefined();
    expect(hold({ reviewer: "sam" })).toBeTruthy();
    expect(hold({ risk: "shared" })).toBeTruthy();
    expect(hold({ risk: "critical" })).toBeTruthy();
    expect(hold({ stage: "testing" })).toBeTruthy();
    expect(hold({ stage: "changes_requested" })).toBeTruthy();
  });
  it("requires the same attempt and version, including after manual edits", () => {
    expect(
      featureReviewHold(linked, "task", "attempt", "original"),
    ).toBeUndefined();
    expect(
      featureReviewHold(linked, "task", "another", "original"),
    ).toBeTruthy();
    expect(
      featureReviewHold(linked, "task", "attempt", "changed"),
    ).toBeTruthy();
  });
  it("allows a verified sibling integration until the source changes again", () => {
    const partiallyIntegrated = {
      ...linked,
      current_versions: { task: "rebased" },
    };
    expect(
      featureReviewHold(partiallyIntegrated, "task", "attempt", "rebased"),
    ).toBeUndefined();
    expect(
      featureReviewHold(partiallyIntegrated, "task", "attempt", "changed"),
    ).toBeTruthy();
    for (const freshness of ["stale", "conflict", "unavailable"] as const)
      expect(
        featureReviewHold(
          { ...partiallyIntegrated, freshness },
          "task",
          "attempt",
          "rebased",
        ),
      ).toBeTruthy();
  });
});

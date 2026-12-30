import { expect, it } from "vitest";
import { changeSummary, mergeRisk } from "./review-overview.model";

it("summarizes the revision and only totals known line counts", () => {
  const files = [
    { path: "main.go", status: "M", added: 4, deleted: 2 },
    { path: "old.go", status: "D", added: 0, deleted: 10 },
  ];
  const data = { version: "one", files };
  expect(changeSummary(data)).toEqual({
    summary: "Modified main.go. Deleted old.go.",
    lines: { added: 4, deleted: 12 },
  });
  expect(changeSummary({ ...data, truncated: true }).lines).toBeUndefined();
  expect(
    changeSummary({
      ...data,
      files: [...files, { path: "logo.png", status: "A" }],
    }).lines,
  ).toBeUndefined();
});

it("summarizes large revisions by the busiest folders", () => {
  const files = [
    "README.md",
    "src/api/a",
    "src/api/b",
    "src/api/c",
    "tests/unit",
    "docs/page",
  ].map((path) => ({ path, status: "M" }));
  expect(changeSummary({ version: "one", files }).summary).toBe(
    "Modified 6 files across 4 folders including src/api/, the project root, and tests/.",
  );
});

it("separates blockers, security warnings and missing information", () => {
  const scan = {
    status: "complete" as const,
    counts: { New: 0, Existing: 0, Fixed: 0, Unknown: 0 },
  };
  const input = { blockers: 0, discussions: 0, incomplete: false, scan };
  expect(mergeRisk(input).label).toBe("No blockers found");
  for (const status of ["unavailable", "running", "partial"] as const)
    expect(mergeRisk({ ...input, scan: { ...scan, status } }).label).toBe(
      "Checks incomplete",
    );
  expect(mergeRisk({ ...input, discussions: undefined }).label).toBe(
    "Checks incomplete",
  );
  expect(mergeRisk({ ...input, incomplete: true }).label).toBe(
    "Checks incomplete",
  );
  scan.counts.New = 2;
  expect(mergeRisk(input)).toMatchObject({
    blocked: false,
    label: "Needs review",
  });
  expect(mergeRisk({ ...input, blockers: 1 }).text).toContain(
    "Resolve 1 blocking comment",
  );
  expect(mergeRisk({ ...input, conflicts: 2 }).blocked).toBe(true);
  expect(mergeRisk({ ...input, hold: "Waiting for the tester." }).blocked).toBe(
    true,
  );
});

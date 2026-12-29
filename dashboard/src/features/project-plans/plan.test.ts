import { expect, test } from "vitest";
import type { BoardCard } from "@/features/delivery/board-api";
import { exportPlan, readPlan } from "./plan";
import starter from "./london-weather.json";

const read = (value: unknown) =>
  readPlan(new File([JSON.stringify(value)], "tasks.json"));

test("the built-in starter uses the same file format as downloaded plans", async () => {
  expect(await read(starter)).toEqual(starter);
});

test("rejects invalid or non-portable ticket fields before import", async () => {
  for (const change of [
    { workspace_id: "local" },
    { title: "   " },
    { description: "x".repeat(60001) },
    { dependencies: [{ task: 1, mode: "related" }] },
    { dependencies: [{ task: 2, mode: "related" }] },
  ]) {
    await expect(
      read({ ...starter, tasks: [{ ...starter.tasks[0], ...change }] }),
    ).rejects.toThrow();
  }
  await expect(
    read({ ...starter, tasks: Array(201).fill(starter.tasks[0]) }),
  ).rejects.toThrow(/200 tasks/);
  await expect(read("x".repeat(1_000_000))).rejects.toThrow(/1 MB/);
});

test("export preserves required links and refuses to drop dependencies", () => {
  const first = {
    id: "a",
    number: 2,
    title: "Prepare",
    stage: "planned",
    work: { kind: "software" },
  } as BoardCard;
  const second = {
    ...first,
    id: "b",
    number: 6,
    title: "Publish",
    require_dependencies: true,
    dependencies: ["a"],
  };
  expect(exportPlan("Docs", [second, first]).tasks[1].dependencies).toEqual([
    { task: 1, mode: "decision" },
  ]);
  expect(() => exportPlan("Docs", [second])).toThrow(/outside this export/);
  expect(() => exportPlan("Docs", [])).toThrow(/no named/);
});

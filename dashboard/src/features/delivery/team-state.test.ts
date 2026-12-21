import { expect, it } from "vitest";
import {
  teamScope,
  teamActivity,
  needsAttention,
  blocksStart,
  pendingDependencies,
  taskIsForMember,
} from "./team-state";
import type { BoardCard } from "./board-api";
const card = (state: string) =>
  ({ work: { state }, stage: "planned" }) as BoardCard;
it("separates planning from executable queues and failed attempts", () => {
  expect(teamScope(card("draft"))).toBe("planned");
  expect(teamActivity(card("planned"))).toBe("Not started");
  expect(teamScope(card("queued"))).toBe("active");
  expect(teamScope(card("failed"))).toBe("active");
  expect(teamScope(card("completed"))).toBe("completed");
  expect(needsAttention(card("completed"), 0)).toBe(false);
  expect(needsAttention(card("awaiting_review"), 0)).toBe(true);
});

it("never unlocks required work through issue closure or discard", () => {
  const dependent = {
    ...card("planned"),
    dependencies: ["dep"],
    require_dependencies: true,
  };
  for (const state of ["planned", "closed", "cancelled", "failed"]) {
    const dep = { ...card(state), stage: "done" as const };
    const tasks = new Map([["dep", dep]]);
    expect(blocksStart(dependent, tasks)).toBe(true);
    expect(pendingDependencies(dependent, tasks)).toEqual(["dep"]);
  }
});
it("separates related work, approved decisions and integrated work", () => {
  const dependent = { ...card("planned"), dependencies: ["dep"] };
  const dep = card("awaiting_review");
  const tasks = new Map([["dep", dep]]);
  const related: BoardCard = {
    ...dependent,
    dependency_modes: { dep: "related" },
  };
  const decision: BoardCard = {
    ...dependent,
    dependency_modes: { dep: "decision" },
  };
  const integrated: BoardCard = {
    ...dependent,
    dependency_modes: { dep: "integrated" },
  };
  dep.work.reviewer_id = "reader";
  dep.work.latest_attempt_id = "new";
  dep.work.approval = {
    attempt: "old",
    reviewer: "reader",
    at: "2026-12-01",
    version: "123",
  };
  expect(pendingDependencies(related, tasks)).toEqual([]);
  expect(blocksStart(decision, tasks)).toBe(true);
  expect(blocksStart(integrated, tasks)).toBe(false);
  expect(taskIsForMember(dep, "reader", "reader@example.org")).toBe(true);
  dep.work.approval.attempt = "new";
  expect(blocksStart(decision, tasks)).toBe(false);
  expect(pendingDependencies(integrated, tasks)).toEqual(["dep"]);
  expect(teamActivity(dep)).toBe("Awaiting integration");
  expect(taskIsForMember(dep, "reader", "reader@example.org")).toBe(false);
  dep.work.state = "completed";
  expect(pendingDependencies(integrated, tasks)).toEqual(["dep"]);
  dep.work.file_space = "worktree";
  expect(pendingDependencies(integrated, tasks)).toEqual(["dep"]);
  dep.work.approval.integrated_at = "2026-12-02";
  expect(pendingDependencies(integrated, tasks)).toEqual([]);
});

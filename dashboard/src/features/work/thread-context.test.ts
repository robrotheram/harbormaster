import { expect, it } from "vitest";
import type { WorkItem } from "./api";
import { nextThreadWorker, threadContext } from "./thread-context";

const task: WorkItem = {
  id: "work_123456789",
  project_id: "shop",
  workspace_id: "ws_123456789",
  latest_attempt_id: "attempt_2",
  kind: "software",
  file_space: "worktree",
  state: "awaiting_review",
  created_at: "2026-12-01",
  updated_at: "2026-12-01",
  specification_path: "work-requests/first.md",
  specification_digest: "digest",
  provider: "claude",
  model: "sonnet",
};
const orders = {
  project_id: task.project_id,
  id: task.workspace_id,
  name: "Orders",
};
const reports = { ...orders, id: "ws_reports", name: "Reports" };

it("distinguishes concurrent tasks on one worker by the shared board reference", () => {
  expect(threadContext(task, orders, 27)).toEqual({
    workspace: "Orders",
    task: "#27",
    agent: "Claude sonnet",
  });
  expect(threadContext({ ...task, id: "other" }, orders, 28).task).toBe("#28");
  expect(threadContext(task, orders).task).toBe("#3456789");
});

it("does not borrow a different project's or worker's label", () => {
  expect(
    threadContext(task, { ...orders, project_id: "another" }).workspace,
  ).toBe("Worker #3456789");
  expect(threadContext(task, reports).workspace).toBe("Worker #3456789");
  expect(threadContext({ ...task, automatic_worker: true }).workspace).toBe(
    "Project Agent",
  );
  expect(
    threadContext({ ...task, model: undefined, provider: undefined }).agent,
  ).toBe("Worker default");
});

it("shows the worker and model that produced earlier output separately from the next destination", () => {
  const older = {
    id: "attempt_1",
    work_item_id: task.id,
    workspace_id: reports.id,
    state: "completed",
    provider: "codex",
    model: "gpt-example",
    created_at: task.created_at,
    updated_at: task.updated_at,
  };
  expect(threadContext(task, reports, 27, older)).toEqual({
    workspace: "Reports",
    task: "#27",
    agent: "Codex gpt-example",
  });
  expect(nextThreadWorker(task, older.workspace_id, orders)).toBe(
    "Next message goes to Orders",
  );
  expect(nextThreadWorker(task, older.workspace_id, reports, reports.id)).toBe(
    "Next message goes to Reports",
  );
  expect(
    threadContext(task, orders, 27, {
      ...older,
      id: "attempt_2",
      workspace_id: orders.id,
    }).agent,
  ).toBe("Codex gpt-example");
  expect(nextThreadWorker(task, orders.id, orders)).toBeUndefined();
});

it("flags unavailable handoffs instead of implying an automatic fallback", () => {
  expect(nextThreadWorker(task, orders.id, reports, reports.id)).toBe(
    "Next message goes to Reports",
  );
  expect(nextThreadWorker(task, orders.id, undefined, reports.id)).toBe(
    "Selected worker unavailable",
  );
  expect(
    nextThreadWorker(
      task,
      orders.id,
      { ...reports, project_id: "other" },
      reports.id,
    ),
  ).toBe("Selected worker unavailable");
  expect(nextThreadWorker({ ...task, automatic_worker: true }, orders.id)).toBe(
    "Next message goes to Project Agent",
  );
});

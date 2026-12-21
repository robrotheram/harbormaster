import { expect, it } from "vitest";
import type { Project } from "@/shared/types";
import type { BoardCard } from "./board-api";
import type { Feature } from "./feature-api";
import { promotionTasks, workspaceBrief } from "./feature-promotion";

const project: Project = {
  id: "shop",
  name: "Shop",
  created_at: "",
  repositories: [
    { name: "Orders" },
    { name: "Payments" },
    { name: "Identity" },
  ],
};
const owner = "maya";

function card(number: number, title?: string): BoardCard {
  const id = "work_" + number;
  return {
    id,
    number,
    title,
    project_id: project.id,
    revision: title ? 1 : 0,
    dirty: false,
    attention: false,
    stage: "running",
    work: {
      id,
      project_id: project.id,
      workspace_id: "private_worker",
      kind: "software",
      controller_id: owner,
      chat_access: "owner",
      state: "running",
      latest_attempt_id: "attempt",
      file_space: "worktree",
      specification_path: "work-requests/private.md",
      specification_digest: "private_digest",
      model: "private_model",
      created_at: "",
      updated_at: "",
    },
  };
}

function promote(cards: BoardCard[], features: Feature[] = []) {
  return promotionTasks(
    project,
    cards.map((c) => c.id),
    cards,
    features,
    owner,
  );
}

it("only uses public references for threads without published titles", () => {
  const tasks = promote([card(7), card(9)]);
  const draft = workspaceBrief(project, owner, tasks);
  expect(draft.title).toBe("Shop changes #7, #9");
  expect(draft.example).toContain("#9");
  expect(draft.services).toEqual([]);
  expect(draft.owner).toBe(owner);
  expect(draft.reviewer).toBe("");
  expect(JSON.stringify({ tasks, draft })).not.toContain("private");
  const single = { ...project, repositories: [{ name: "Orders" }] };
  expect(workspaceBrief(single, owner, tasks).services).toEqual(["Orders"]);
});

it("suggests edit scope from the active approval and imported issue", () => {
  const order = card(7, "Cancel an order");
  const repositories = [
    { name: "Orders", pending: true },
    { name: "Identity", pending: false },
    { name: "private_unknown", pending: true },
  ];
  order.work.approval = {
    attempt: "attempt",
    at: "",
    reviewer: "tester",
    version: "1",
    repositories,
    note: "private_feedback",
  };
  const payment = card(9, "Refund once");
  payment.source = {
    connection_id: "forge",
    repository: "organization/payments.git",
    number: 1,
    url: "",
    title: "private_source",
    state: "open",
    synced_at: "",
  };
  const draft = workspaceBrief(project, owner, promote([order, payment]));
  expect(draft.title).toBe("Cancel an order");
  expect(draft.example).toContain("#9 · Refund once");
  expect(draft.services).toEqual(["Orders", "Payments"]);
  expect(draft.risk).toBe("shared");
  expect(JSON.stringify(draft)).not.toContain("private");
  order.work.latest_attempt_id = "newer";
  expect(workspaceBrief(project, owner, promote([order])).services).toEqual([]);
});

it("shows specific exceptions and omits the affected tasks from the draft", () => {
  const [linked, transferred, closed, worker, hidden, outside, archived] =
    Array.from({ length: 7 }, (_, i) => card(i + 1, "Excluded"));
  transferred.work.controller_id = "other";
  closed.work.state = "completed";
  worker.work.file_space = "worker";
  hidden.revision = 0;
  hidden.work.latest_attempt_id = undefined;
  outside.project_id = "other";
  archived.work.archived = true;
  const planned = card(8, "Retry payment");
  planned.work.state = "planned";
  planned.work.latest_attempt_id = undefined;
  const tasks = promote(
    [linked, transferred, closed, worker, hidden, outside, archived, planned],
    [{ work_ids: [linked.id] } as Feature],
  );
  expect(tasks.map((task) => task.unavailable)).toEqual([
    "Already linked to a feature",
    "Controlled by another developer",
    "Task finished",
    "Requires a software worktree",
    "Send a first message to start this task",
    "Task unavailable",
    undefined,
    undefined,
  ]);
  expect(tasks[6].archived).toBe(true);
  const draft = workspaceBrief(
    project,
    owner,
    tasks.filter((task) => !task.archived),
  );
  expect(draft.title).toBe(planned.title);
  expect(draft.example).not.toContain("Excluded");
});

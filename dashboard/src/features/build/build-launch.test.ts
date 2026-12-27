import { afterEach, expect, it, vi } from "vitest";
import type { Feature } from "@/features/delivery/feature-api";
import { launchBuild, workspaceName, type BuildReceipt } from "./build-launch";

afterEach(() => vi.unstubAllGlobals());
const task = {
  id: "work_1",
  project_id: "shop",
  workspace_id: "worker",
  kind: "software",
};
const group = { id: "space", name: "Private name", work_ids: [task.id] };
const attempt = { id: "run", work_item_id: task.id, workspace_id: "worker" };
const selection = { provider: "codex", model: "example" };
const feature: Feature = {
  id: "returns",
  project_id: "shop",
  revision: 5,
  brief: 2,
  stage: "draft",
  title: "Returns",
  example: "Return a purchase",
  owner: "developer",
  risk: "local",
  services: [],
  test_services: [],
  contracts: [],
  history: [],
  updated_at: "",
  work_ids: [],
};
const linked = {
  ...feature,
  stage: "building",
  revision: 6,
  work_ids: [task.id],
};

function launch(...responses: unknown[]) {
  const calls: { path: string; body?: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    calls.push({
      path,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    const reply = responses.shift();
    if (reply instanceof Error) throw reply;
    return Response.json(reply);
  });
  let receipt: BuildReceipt = {
    createKey: "create",
    spaceId: group.id,
    workspace: "worker",
    kind: "software",
    selection,
  };
  const start = (feature?: Feature, instruction = "Private request") =>
    launchBuild("shop", receipt, group.name, instruction, feature, (next) => {
      receipt = next;
    });
  return { calls, start };
}

it("names a private workspace from one line, bounded by Unicode characters", () => {
  expect(workspaceName("  New\tcheckout\r\nMore context")).toBe("New checkout");
  expect(workspaceName("🛒".repeat(102))).toBe("🛒".repeat(100));
  expect(workspaceName(" \n ")).toBe("New workspace");
});

it("retries attaching an empty workspace without dispatching a run", async () => {
  const { calls, start } = launch(task, new Error(), group);
  await expect(start(undefined, "")).rejects.toThrow();
  await expect(start(undefined, "  \n")).resolves.toEqual(task.id);
  expect(calls.map((call) => call.path)).toEqual([
    "/ui-api/work-items",
    "/ui-api/projects/shop/build-spaces",
    "/ui-api/projects/shop/build-spaces",
  ]);
  expect(calls[1]).toEqual(calls[2]);
});

it("links only the work ID to the feature before sending the private instructions", async () => {
  const { calls, start } = launch(task, group, linked, attempt);
  await expect(start(feature)).resolves.toEqual(task.id);
  expect(calls).toEqual([
    {
      path: "/ui-api/work-items",
      body: {
        project_id: "shop",
        workspace_id: "worker",
        kind: "software",
        empty_thread: true,
        presentation: "interactive-v1",
        idempotency_key: "create",
        ...selection,
      },
    },
    {
      path: "/ui-api/projects/shop/build-spaces",
      body: { id: group.id, name: group.name, work: task.id },
    },
    {
      path: "/ui-api/projects/shop/features",
      body: { id: feature.id, action: "link", revision: 5, work: task.id },
    },
    {
      path: "/ui-api/work-items/work_1/continue",
      body: {
        project_id: "shop",
        instruction: "Private request",
        presentation: "interactive-v1",
        expected_attempt_id: "",
        idempotency_key: expect.any(String),
        selection,
      },
    },
  ]);
});

it("reuses the same work ID after an ambiguous attachment", async () => {
  const { calls, start } = launch(task, new Error(), group, attempt);
  await expect(start()).rejects.toThrow();
  await expect(start()).resolves.toEqual(task.id);
  expect(calls).toHaveLength(4);
  expect(calls[1]).toEqual(calls[2]);
});

it("checks for a successful link after losing the response", async () => {
  const { calls, start } = launch(
    task,
    group,
    new Error(),
    { items: [linked] },
    attempt,
  );
  await expect(start(feature)).rejects.toThrow();
  expect(calls).toHaveLength(3);
  await expect(start(feature)).resolves.toEqual(task.id);
  expect(calls[3]).toEqual({
    path: "/ui-api/projects/shop/features",
    body: undefined,
  });
  expect(calls).toHaveLength(5);
});

it("retries just the first message with its existing key until the prompt changes", async () => {
  const { calls, start } = launch(
    task,
    group,
    linked,
    new Error(),
    new Error(),
    attempt,
  );
  await expect(start(feature)).rejects.toThrow();
  await expect(start(feature)).rejects.toThrow();
  await expect(start(feature, "Revised")).resolves.toEqual(task.id);
  expect(calls).toHaveLength(6);
  expect(calls[3]).toEqual(calls[4]);
  expect(calls[5].body?.idempotency_key).not.toEqual(
    calls[3].body?.idempotency_key,
  );
});

it.each([
  { ...task, project_id: "foreign" },
  { ...task, workspace_id: "other" },
  { ...task, kind: "desktop" },
  { ...task, chat_access: "outputs" },
])(
  "stops before naming or sending on an unexpected work item %j",
  async (item) => {
    const { calls, start } = launch(item);
    await expect(start()).rejects.toThrow();
    expect(calls).toHaveLength(1);
  },
);

import { mockSpeech } from "./voice-fixture";
import { test, expect } from "@playwright/test";
test("starting the project assistant uses one backend workflow", async ({
  page,
}) => {
  const project = {
    id: "p_a",
    name: "Research",
    created_at: "2026-11-01T10:00:00Z",
  };
  const workspace = {
    id: "ws_" + "1".repeat(32),
    project_id: project.id,
    name: "Hermes",
    agent_kind: "hermes",

    state: "READY",
    ready: true,
    active_runs: 0,
    background_jobs: 0,
    runtime_type: "firecracker",
    isolation_status: "jailed-vm",
    network_status: "no-nic-vsock",
    cpu_limit: 1,
    memory_limit_bytes: 1073741824,
    created_at: project.created_at,
    updated_at: project.created_at,
  };
  const mutations: { path: string; body: unknown }[] = [];
  await page.route("**/ui-api/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    if (req.method() === "POST")
      mutations.push({ path, body: req.postDataJSON() });
    const responses: Record<string, unknown> = {
      "/ui-api/projects": { items: [project] },
      "/ui-api/connection-profiles": { items: [] },
      "/ui-api/workspaces": { items: [workspace] },
      "/ui-api/projects/p_a/hermes": {
        config: {
          project_id: project.id,
          provider: "openai-codex",
          model: "approved-model",
          mode: "workspace",
          connection_profile_id: "",
          matrix: null,
          revision: 1,
          updated_at: null,
        },
        saved: true,
        runtime_available: true,
        runtime_status: "available",
        matrix_available: true,
        matrix_state: "disconnected",
        workspace_id: workspace.id,
        workspace_ready: mutations.length > 0,
      },
      "/ui-api/projects/p_a/hermes/assistant": workspace,
    };
    await route.fulfill({
      status: path in responses ? 200 : 404,
      contentType: "application/json",
      body: JSON.stringify(
        responses[path] || { code: "NOT_FOUND_OR_FORBIDDEN" },
      ),
    });
  });
  await page.goto("/app/projects/p_a/hermes");
  await page.getByRole("button", { name: "Start Hermes", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Agents", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(/projects\/p_a\/workspaces\?tab=hermes$/);
  await expect(
    page.getByRole("button", { name: "Work with Hermes" }),
  ).toBeVisible();
  expect(mutations).toHaveLength(1);
  expect(mutations[0]).toMatchObject({
    path: "/ui-api/projects/p_a/hermes/assistant",
    body: { idempotency_key: expect.any(String) },
  });
});

test("Hermes voice sends a finished instruction and reads the result of that task", async ({
  page,
}) => {
  await mockSpeech(page);
  const workspace = {
    id: "ws_hermes",
    project_id: "p_a",
    agent_kind: "hermes",
    name: "Hermes",
    ready: true,
    state: "READY",
  };
  const task = { id: "task_one", state: "completed" };
  const result = "The workshop starts at noon.";
  const posts: string[] = [];
  await page.route("**/ui-api/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const send = (json: unknown) => route.fulfill({ json });
    if (path.endsWith("/projects"))
      return send({ items: [{ id: "p_a", name: "Planning" }] });
    if (path.endsWith("/workspaces")) return send({ items: [workspace] });
    if (path.endsWith("/hermes"))
      return send({
        config: {
          project_id: "p_a",
          mode: "workspace",
          model: "approved-model",
          provider: "openai-codex",
        },
        saved: true,
        runtime_available: true,
        workspace_id: workspace.id,
        workspace_ready: true,
      });
    if (path.endsWith("/tasks")) {
      posts.push(req.postDataJSON().instruction);
      return send(task);
    }
    if (path.endsWith("/tasks/task_one")) return send(task);
    if (path.endsWith("/result"))
      return send({ content: result, next_offset: -1 });
    return send({ items: [] });
  });
  await page.goto("/app/projects/p_a/assistant");
  await expect(page).toHaveURL(/projects\/p_a\/workspaces\?tab=hermes$/);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Work with Hermes").click();
  await page.evaluate(() =>
    localStorage.setItem("words", "When is the workshop?"),
  );
  await button("Talk and send").click();
  await expect(button("Run task")).toHaveCount(0);
  expect(posts).toEqual([]);
  await page.evaluate(() => window.dispatchEvent(new Event("finish-speech")));
  await expect(button("Stop reply audio")).toBeVisible();
  expect(posts).toEqual(["When is the workshop?"]);
  expect(await page.evaluate(() => localStorage.getItem("spoken"))).toBe(
    result,
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(button("Read reply aloud")).toBeVisible();
});

import { mockSession } from "./session";
import { test, expect, type Page, type TestInfo } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import type { Feature } from "../src/features/delivery/feature-api";
import type { BuildSpace } from "../src/features/build/api";

const now = new Date().toISOString();
const prompt = "Add a private fraud check on checkout";
const project = {
  id: "A",
  name: "Shop",
  repositories: ["Orders", "Billing", "Stock", "Mail"].map((name) => ({
    name,
  })),
};
const requestBox = (page: Page) =>
  page.getByRole("textbox", { name: "Message to your agent" });
const profile = (page: Page) =>
  page.getByRole("combobox", { name: "Work profile" });
const addAgent = (page: Page) =>
  page.getByRole("button", { name: "Add agent", exact: true });
const createWorkspace = (page: Page) =>
  page.getByRole("button", { name: "Create workspace", exact: true });
const build = (page: Page) =>
  page.getByRole("button", { name: "Build", exact: true });
const bar = (page: Page) =>
  page.getByRole("navigation", { name: "Current workspace" });
const taskDetails = (page: Page) =>
  page.getByRole("button", { name: /^Task details/ });
async function openWorkspaceDetails(page: Page) {
  await taskDetails(page).click();
  await expect(bar(page)).toBeVisible();
}
async function closeWorkspaceDetails(page: Page) {
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);
}
const projectLink = (page: Page, name: "Workspaces" | "Conversations") =>
  page
    .getByRole("navigation", { name: "Project navigation" })
    .getByRole("link", { name, exact: true });
async function expectSeparateProjectLinks(page: Page) {
  await expect
    .poll(async () => {
      const [chats, spaces] = await Promise.all([
        projectLink(page, "Conversations").boundingBox(),
        projectLink(page, "Workspaces").boundingBox(),
      ]);
      return !!(chats && spaces && chats.x === spaces.x && chats.y < spaces.y);
    })
    .toBe(true);
}
async function expectWorkspaceContext(page: Page) {
  await expect(taskDetails(page)).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  await expect(projectLink(page, "Workspaces")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(projectLink(page, "Conversations")).not.toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(
    page.getByRole("complementary", { name: "Thread panel" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Hide thread panel" }),
  ).toHaveCount(0);
}
async function capture(
  page: Page,
  info: TestInfo,
  name: string,
  fullPage = true,
) {
  if (process.env.BUILD_SCREENSHOTS)
    await page.screenshot({
      path: info.outputPath(name + ".png"),
      fullPage,
      animations: "disabled",
    });
}
async function factory(page: Page) {
  const agent = {
    id: "ws_one",
    name: "Project Agent",
    project_id: "A",
    state: "RUNNING",
    project_agent: true,
    project_worktrees: true,
    ready: true,
    active_runs: 0,
    agent_kind: "codex",
  };
  const workers = [agent];
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  const spaces: BuildSpace[] = [];
  const work: {
    id: string;
    project_id: string;
    workspace_id: string;
    state: string;
    chat_access: string;
    latest_attempt_id: string;
  }[] = [];
  const instructions = new Map<string, string>();
  const state: { failSend: boolean; feature?: Feature } = { failSend: false };
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await mockSession(page, {
    id: "maya",
    name: "Maya",
    email: "maya@example.com",
  });
  await page.route("**/ui-api/**", async (r) => {
    const req = r.request(),
      path = new URL(req.url()).pathname.replace("/ui-api", "");
    const reply = (json: unknown, status = 200) => r.fulfill({ json, status });
    const body = req.method() === "POST" ? req.postDataJSON() : undefined;
    if (body) posts.push({ path, body });
    if (path === "/projects") return reply({ items: [project] });
    if (path.endsWith("/members"))
      return reply({
        user_id: "maya",
        can_manage: false,
        items: ["maya", "sam"].map((user_id) => ({
          user_id,
          status: "active",
          role: "member",
          email: user_id + "@example.com",
        })),
      });
    if (path.endsWith("/capabilities")) return reply({ can_start: true });
    if (path === "/workspaces") {
      if (!body) return reply({ items: workers });
      const worker = {
        ...agent,
        id: "ws_two",
        project_agent: false,
        name: body.name,
        active_runs: 0,
      };
      workers.push(worker);
      return reply(worker);
    }
    if (path === "/workspaces/ws_one/start" && body) {
      agent.ready = true;
      agent.state = "RUNNING";
      return reply(agent);
    }
    if (path.endsWith("/models"))
      return reply({ workspace_id: path.split("/")[2], items: [] });
    if (path.endsWith("/build-spaces")) {
      if (!body) return reply({ items: spaces });
      let space = spaces.find((s) => s.id === body.id);
      if (!space) {
        space = { id: body.id, name: body.name, work_ids: [] };
        spaces.push(space);
      }
      if (body.work && !space.work_ids.includes(body.work))
        space.work_ids.push(body.work);
      if (!body.work) space.name = body.name;
      return reply(space);
    }
    if (path.endsWith("/features")) {
      if (!body) return reply({ items: state.feature ? [state.feature] : [] });
      if (body.action === "create")
        state.feature = {
          ...body.brief,
          id: "feature_1",
          project_id: "A",
          brief: 1,
          revision: 1,
          stage: "building",
          work_ids: body.work_ids,
          history: [],
          updated_at: now,
        };
      if (body.action === "link" && state.feature) {
        state.feature.work_ids.push(body.work);
        state.feature.revision++;
      }
      return reply(state.feature);
    }
    if (path === "/board")
      return reply({
        items: work
          .filter((item) => item.latest_attempt_id)
          .map((item, i) => ({
            id: item.id,
            project_id: "A",
            number: i + 41,
            priority: "normal",
            stage: "running",
            revision: 1,
            dependencies: [],
            work: item,
          })),
      });
    if (path === "/work-items") {
      if (!body) return reply({ items: work });
      const created = {
        id: "work_" + (work.length + 1),
        project_id: "A",
        kind: body.kind,
        file_space: "worktree",
        workspace_id: body.workspace_id || agent.id,
        chat_access: "owner",
        controller_id: "maya",
        automatic_worker: !body.workspace_id || body.workspace_id === agent.id,
        provider: body.provider,
        model: body.model,
        reasoning_effort: body.reasoning_effort,
        state: "draft",
        latest_attempt_id: "",
        created_at: now,
        updated_at: now,
        specification_path: "",
        specification_digest: "",
      };
      work.push(created);
      return reply(created);
    }
    const item = work.find((w) => path.split("/")[2] === w.id);
    if (item) {
      const attempt = () => ({
        id: item.latest_attempt_id,
        workspace_id: item.workspace_id,
        work_item_id: item.id,
        project_id: "A",
        state: "running",
        created_at: now,
        started_at: now,
      });
      if (path.endsWith("/profile")) {
        Object.assign(item, { workspace_profile: body.profile });
        return reply(item);
      }
      if (path.endsWith("/continue")) {
        if (state.failSend) {
          state.failSend = false;
          return reply({ code: "WORKER_UNAVAILABLE" }, 503);
        }
        instructions.set(item.id, body.instruction);
        Object.assign(item, {
          state: "running",
          specification_path: "work-requests/demo.md",
          specification_digest: "a".repeat(64),
          ...body.selection,
        });
        item.latest_attempt_id = "attempt_" + item.id;
        workers.find((w) => w.id === item.workspace_id)!.active_runs++;
        return reply(attempt());
      }
      if (path.endsWith("/files")) return reply({ paths: [] });
      if (path.endsWith("/instruction"))
        return reply({
          work_item_id: item.id,
          project_id: "A",
          instruction: instructions.get(item.id),
        });
      if (path.endsWith("/attempts"))
        return reply({ items: item.latest_attempt_id ? [attempt()] : [] });
      if (path.endsWith("/" + item.id)) return reply(item);
    }
    return reply({ items: [] });
  });
  return { state, posts, spaces, work, workers, errors, instructions };
}

async function nameWorkspace(page: Page, name: string) {
  await page.getByRole("button", { name: "Advanced options" }).click();
  await page.getByLabel("Workspace name", { exact: true }).fill(name);
}
async function sendFirst(page: Page) {
  await expect(page).toHaveURL(/work=work_1.*view=conversation/);
  await requestBox(page).fill(prompt);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(requestBox(page)).toHaveValue("");
}

async function requireModels(
  page: Page,
  items: { provider: string; model: string }[],
) {
  await page.route("**/ui-api/**/capabilities*", (route) =>
    route.fulfill({
      json: { can_start: true, requires_agent_selection: true },
    }),
  );
  await page.route("**/ui-api/workspaces/ws_one/models*", (route) =>
    route.fulfill({ json: { workspace_id: "ws_one", items } }),
  );
}

test("create a workspace before starting a worker and send the first message later", async ({
  page,
}, info) => {
  const f = await factory(page);
  Object.assign(f.workers[0], { state: "STOPPED", ready: false });
  const selected = { provider: "codex", model: "example-model" };
  await requireModels(page, [selected]);
  await page.goto("/app/projects/A/build");
  await expect(createWorkspace(page)).toBeEnabled();
  await capture(page, info, "create-blank");
  await createWorkspace(page).click();
  await expect(page).toHaveURL(/work=work_1.*view=conversation/);
  await expect(requestBox(page)).toBeFocused();
  await expect(requestBox(page)).toHaveValue("");
  await expectWorkspaceContext(page);
  await capture(page, info, "empty-chat");
  await projectLink(page, "Workspaces").click();
  await page
    .getByRole("region", { name: "Threads", exact: true })
    .getByRole("link", { name: /^Untitled conversation/ })
    .click();
  await expect(page).toHaveURL(/work=work_1.*view=conversation/);
  await page.reload();
  await expect(requestBox(page)).toBeEditable();
  const send = page.getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeDisabled();
  expect(f.posts.map((p) => p.path)).toEqual([
    "/work-items",
    "/projects/A/build-spaces",
  ]);
  expect(f.posts[0].body).toMatchObject({
    empty_thread: true,
    kind: "software",
  });
  expect(f.posts[0].body).not.toHaveProperty("instruction");
  expect(f.posts[0].body).not.toHaveProperty("model");
  expect(f.spaces).toMatchObject([
    { name: "New workspace", work_ids: ["work_1"] },
  ]);
  await requestBox(page).fill(prompt);
  await expect(send).toBeEnabled();
  expect(f.instructions.size).toBe(0);
  await send.click();
  await expect.poll(() => f.instructions.get("work_1")).toBe(prompt);
  expect(f.posts.slice(2).map((p) => p.path)).toEqual([
    "/workspaces/ws_one/start",
    "/work-items/work_1/continue",
  ]);
  expect(f.posts.at(-1)?.body).toMatchObject({
    expected_attempt_id: "",
    selection: selected,
  });
  expect(f.errors).toEqual([]);
});

test("choose a provider in an empty desktop workspace before the first send", async ({
  page,
}) => {
  const f = await factory(page);
  const selected = { provider: "claude", model: "chosen-model" };
  await requireModels(page, [
    { provider: "codex", model: "other-model" },
    selected,
  ]);
  await page.goto("/app/projects/A/build");
  await profile(page).selectOption("desktop");
  await expect(
    page.getByRole("button", { name: /^Choose model:/ }),
  ).toBeEnabled();
  await expect(
    page.getByRole("combobox", { name: "Model", exact: true }),
  ).toHaveCount(0);
  await createWorkspace(page).click();
  await expect(page).toHaveURL(/work=work_1.*view=conversation/);
  await requestBox(page).fill(prompt);
  const send = page.getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeDisabled();
  await page.getByRole("button", { name: /^Choose model:/ }).click();
  await page
    .getByRole("combobox", { name: "Model", exact: true })
    .selectOption({ label: "chosen-model · Claude" });
  await page.keyboard.press("Escape");
  await send.click();
  await expect.poll(() => f.instructions.get("work_1")).toBe(prompt);
  expect(f.posts[0].body).toMatchObject({
    empty_thread: true,
    kind: "desktop",
  });
  expect(f.posts[0].body).not.toHaveProperty("model");
  expect(f.posts.at(-1)?.body.selection).toMatchObject(selected);
  expect(f.errors).toEqual([]);
});

test("keep the name and profile of an empty workspace while the agent is busy", async ({
  page,
}) => {
  const f = await factory(page);
  f.workers[0].active_runs = 1;
  await page.goto("/app/projects/A/build");
  await expect(requestBox(page)).toHaveCount(0);
  await profile(page).selectOption("data-science");
  await page.getByRole("button", { name: "Advanced options" }).click();
  const name = page.getByRole("textbox", { name: "Workspace name" });
  await expect(name).toHaveAttribute("placeholder", "New workspace");
  await name.fill("Checkout trends");
  await createWorkspace(page).press("Enter");
  await expect(page).toHaveURL(/work=work_1.*view=conversation/);
  await expect(requestBox(page)).toHaveValue("");
  await expectWorkspaceContext(page);
  expect(f.posts.map((p) => p.path)).toEqual([
    "/work-items",
    "/projects/A/build-spaces",
  ]);
  expect(f.posts[0].body).toMatchObject({
    empty_thread: true,
    kind: "data-science",
  });
  expect(f.spaces[0]).toMatchObject({
    name: "Checkout trends",
    work_ids: ["work_1"],
  });
  expect(f.errors).toEqual([]);
});

for (const kind of ["desktop", "data-science"] as const) {
  test(`launch a ${kind} workspace with a model and keep the profile on retry`, async ({
    page,
  }, info) => {
    const f = await factory(page);
    await page.route("**/ui-api/projects/A/build-spaces", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await page.unroute("**/ui-api/projects/A/build-spaces");
      await route.fulfill({
        status: 503,
        json: { code: "STORAGE_UNAVAILABLE" },
      });
    });
    const selected = { provider: "codex", model: "example-model" };
    await requireModels(page, [selected]);
    await page.goto("/app/projects/A/build");
    await expect(profile(page)).toHaveValue("software");
    await expect(profile(page).locator("option")).toHaveText([
      "Software",
      "Desktop App Development",
      "Research / Data Science",
    ]);
    await expect(requestBox(page)).toHaveCount(0);
    await profile(page).selectOption(kind);
    await expect(createWorkspace(page)).toBeEnabled();
    const picker = page.getByRole("button", {
      name: "Choose model: example-model",
    });
    await picker.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Model settings" });
    await expect(dialog.locator("h3, p")).toHaveCount(0);
    await dialog.getByLabel("Reasoning effort").selectOption("high");
    await page.keyboard.press("Escape");
    await expect(picker).toBeFocused();
    await profile(page).focus();
    await capture(page, info, kind + "-launch");
    await page.setViewportSize({ width: 320, height: 720 });
    await expect(createWorkspace(page)).toBeInViewport();
    await capture(page, info, kind + "-phone");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(320);
    await picker.click();
    await expect(dialog.getByLabel("Reasoning effort")).toHaveValue("high");
    await page.keyboard.press("Escape");
    await nameWorkspace(page, prompt);
    await createWorkspace(page).click();
    const retry = page.getByRole("button", { name: "Retry creation" });
    await expect(retry).toBeEnabled();
    await expect(profile(page)).toBeDisabled();
    await expect(profile(page)).toHaveValue(kind);
    await retry.click();
    await page.setViewportSize({ width: 1400, height: 900 });
    await sendFirst(page);
    await page
      .getByRole("group", { name: "Thread view" })
      .getByRole("button", { name: "Workspace", exact: true })
      .click();
    expect(f.posts.filter((p) => p.path === "/work-items")).toHaveLength(1);
    expect(f.posts[0].body).toMatchObject({
      ...selected,
      kind,
      reasoning_effort: "high",
    });
    expect(f.spaces[0].work_ids).toEqual(["work_1"]);
    expect(f.instructions.get("work_1")).toBe(prompt);
    const tool =
      kind === "desktop"
        ? page.getByText("Workspace desktop", { exact: true })
        : page
            .getByRole("group", { name: "Workspace tools" })
            .getByRole("button", { name: "Analysis", pressed: true });
    await expect(tool).toBeVisible();
    const views = page.getByRole("group", { name: "Thread view" });
    await views
      .getByRole("button", { name: "Conversation", exact: true })
      .click();
    await expect(page.getByLabel("Message to your agent")).toBeVisible();
    await views.getByRole("button", { name: "Workspace", exact: true }).click();
    await expect(tool).toBeVisible();
    await openWorkspaceDetails(page);
    await bar(page).getByRole("link", { name: prompt }).click();
    await expect(profile(page)).toHaveValue("software");
    await expect(
      page.getByRole("region", { name: "Workspace agents" }),
    ).toContainText(prompt);
    await projectLink(page, "Workspaces").click();
    await expect(
      page.getByRole("region", { name: "Threads", exact: true }),
    ).toContainText(prompt);
    expect(f.errors).toEqual([]);
  });
}

test("build from a conversation, reuse the worker and switch agent views", async ({
  page,
}, info) => {
  const f = await factory(page);
  await page.goto("/app/projects/A/conversations");
  await page.getByRole("link", { name: "Start building" }).click();
  await nameWorkspace(page, prompt);
  await expect(createWorkspace(page)).toBeEnabled();
  expect(f.posts).toEqual([]);
  await capture(page, info, "start");
  await createWorkspace(page).click();
  await sendFirst(page);
  await page
    .getByRole("group", { name: "Agent view" })
    .getByRole("button", { name: "Preview", exact: true })
    .click();
  await openWorkspaceDetails(page);
  await expect(
    bar(page).getByRole("link", {
      name: /Workspace overview|Add a private fraud check/,
    }),
  ).toBeVisible();
  await closeWorkspaceDetails(page);
  await expect(
    page.getByRole("region", { name: "Build progress" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect(
    page.getByRole("button", { name: "Agents in " + prompt }),
  ).toHaveAttribute("aria-expanded", "true");
  await expectSeparateProjectLinks(page);
  await expect(page).toHaveURL(/work=work_1.*view=workspace/);
  await capture(page, info, "first");
  const audit = await new AxeBuilder({ page })
    .include(".conversation-thread-heading")
    .include(".space-tree")
    .include('[aria-label="Build progress"]')
    .analyze();
  expect(audit.violations).toEqual([]);
  expect(f.posts.map((p) => p.path)).toEqual([
    "/work-items",
    "/projects/A/build-spaces",
    "/work-items/work_1/continue",
  ]);
  expect(f.posts[0].body).toMatchObject({
    kind: "software",
    empty_thread: true,
    project_id: "A",
  });
  expect(f.instructions.get("work_1")).toBe(prompt);
  const views = page.getByRole("group", { name: "Agent view" });
  const composer = page.getByRole("textbox", { name: "Message to your agent" });
  const draft = "Check the declined payment path next";
  await expect(
    views.getByRole("button", { name: "Preview", pressed: true }),
  ).toBeVisible();
  await views.getByRole("button", { name: "Chat" }).click();
  await composer.fill(draft);
  for (const [name, view] of [
    ["Editor", "files"],
    ["Review", "review"],
    ["Preview", "workspace"],
    ["Chat", "conversation"],
  ]) {
    const button = views.getByRole("button", { name, exact: true });
    await button.click();
    await expect(page).toHaveURL(new RegExp("work=work_1.*view=" + view));
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expectWorkspaceContext(page);
  }
  await expect(composer).toHaveValue(draft);
  await openWorkspaceDetails(page);
  await bar(page).getByRole("link", { name: "Add agent" }).click();
  await expect(page).toHaveURL(/#add-agent$/);
  const rename = page.getByRole("button", {
    name: "Rename workspace " + prompt,
  });
  await rename.focus();
  await rename.press("Enter");
  await page.getByLabel("Private workspace name").fill("Checkout");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(
    page.getByRole("heading", { name: "Checkout", exact: true }),
  ).toBeVisible();
  await requestBox(page).fill("Cover timeouts in Billing");
  await expect(addAgent(page)).toBeDisabled();
  await capture(page, info, "busy");
  await expect(
    page.getByRole("button", { name: "Create parallel worker" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Advanced options" }),
  ).toHaveCount(0);
  await expect(page.getByText(/when the current run finishes/)).toBeVisible();
  f.workers[0].active_runs = 0;
  await expect(addAgent(page)).toBeEnabled({ timeout: 12500 });
  await requestBox(page).press("Control+Enter");
  await openWorkspaceDetails(page);
  await expect(bar(page)).toContainText("Checkout");
  await closeWorkspaceDetails(page);
  await expect(page).toHaveURL(/work=work_2/);
  expect(f.spaces).toEqual([
    {
      id: expect.any(String),
      name: "Checkout",
      work_ids: ["work_1", "work_2"],
    },
  ]);
  expect(f.work.map((w) => w.workspace_id)).toEqual(["ws_one", "ws_one"]);
  expect(f.posts.filter((p) => p.path === "/workspaces")).toHaveLength(0);
  expect(
    f.posts.filter((p) => p.path === "/work-items")[1].body.workspace_id,
  ).toBe("ws_one");
  await expect(composer).toHaveValue("");
  await views.getByRole("button", { name: "Editor" }).click();
  await expect(page).toHaveURL(/work=work_2.*view=files/);
  await openWorkspaceDetails(page);
  await page.getByRole("button", { name: /Switch agent/ }).click();
  await page.getByRole("menuitem", { name: /#41/ }).click();
  await expect(page).toHaveURL(/work=work_1.*view=files/);
  await expect(
    views.getByRole("button", { name: "Editor", pressed: true }),
  ).toBeVisible();
  await expect(composer).toBeHidden();
  await views.getByRole("button", { name: "Chat" }).click();
  await expect(composer).toHaveValue(draft);
  await openWorkspaceDetails(page);
  await bar(page).getByRole("link", { name: "Checkout" }).click();
  await expect(
    page
      .getByRole("region", { name: "Workspace agents" })
      .getByRole("link", { name: /^Editor for / }),
  ).toHaveCount(2);
  await expect
    .poll(async () => {
      const edge = await page.locator("#factory-sidebar").boundingBox();
      const title = await page
        .getByRole("heading", { name: "Checkout", exact: true })
        .boundingBox();
      return !!(title && edge && title.x >= edge.x + edge.width);
    })
    .toBe(true);
  await capture(page, info, "two");
  await page
    .getByRole("region", { name: "Workspace agents" })
    .getByRole("link", { name: /^Chat with / })
    .first()
    .press("Enter");
  await expect(page).toHaveURL(/view=conversation/);
  await projectLink(page, "Conversations").click();
  await expect(projectLink(page, "Conversations")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expectSeparateProjectLinks(page);
  const workspaceShortcut = page.getByRole("button", {
    name: "Agents in Checkout",
  });
  await expect(workspaceShortcut).toBeVisible();
  const thread = page
    .getByRole("complementary", { name: "Threads" })
    .getByRole("button", { name: prompt });
  await expect(thread).toContainText("Checkout");
  await capture(page, info, "conversations");
  await thread.click();
  await expect(page).toHaveURL(/work=work_1.*view=conversation/);
  await expect(
    views.getByRole("button", { name: "Chat", pressed: true }),
  ).toBeVisible();
  await expectWorkspaceContext(page);
  await openWorkspaceDetails(page);
  await expect(bar(page)).toContainText("Checkout");
  await closeWorkspaceDetails(page);
  await expect(workspaceShortcut).toHaveAttribute("aria-expanded", "true");
  await capture(page, info, "chat");
  await expect(composer).toHaveValue(draft);
  expect(f.posts.filter((p) => p.path.endsWith("/continue"))).toHaveLength(2);
  expect(f.errors).toEqual([]);
});

test("retry dispatch in place and share only selected outputs before building from the feature", async ({
  page,
}, info) => {
  const f = await factory(page);
  f.state.failSend = true;
  await page.goto("/app/projects/A/build");
  await nameWorkspace(page, prompt);
  await createWorkspace(page).click();
  await requestBox(page).fill(prompt);
  const send = page.getByRole("button", { name: "Send", exact: true });
  await send.click();
  await expect(page.getByRole("alert")).toBeVisible();
  await send.click();
  await expect(requestBox(page)).toHaveValue("");
  await expect(taskDetails(page)).toBeVisible();
  const sends = f.posts.filter((p) => p.path.endsWith("/continue"));
  expect(sends).toHaveLength(2);
  expect(sends[0].body.idempotency_key).toBe(sends[1].body.idempotency_key);
  expect(f.work).toHaveLength(1);
  f.workers[0].active_runs = 0;
  await openWorkspaceDetails(page);
  await bar(page).getByRole("link", { name: "Add agent" }).click();
  await page.reload();
  await requestBox(page).fill("Explore an alternative");
  await addAgent(page).click();
  await openWorkspaceDetails(page);
  await bar(page).getByRole("link", { name: "Add agent" }).click();
  await expect(
    page.getByRole("button", { name: /Create feature/ }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Link to feature" }).press("Enter");
  await page
    .getByRole("button", { name: "Create a feature from tasks" })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByLabel("What should someone be able to do?"),
  ).toBeVisible();
  await capture(page, info, "promote");
  await expect(
    dialog.getByRole("group", { name: "Workspace tasks" }),
  ).toContainText(prompt);
  await expect(
    dialog.getByRole("group", { name: "Workspace tasks" }),
  ).toContainText("Private title");
  for (const field of await dialog.getByRole("textbox").all()) {
    await expect(field).not.toHaveValue(
      new RegExp(prompt + "|Explore an alternative"),
    );
  }
  await dialog
    .getByRole("group", { name: "Workspace tasks" })
    .getByRole("checkbox", { name: /#42/ })
    .uncheck();
  await dialog
    .getByLabel("What should someone be able to do?")
    .fill("Protect checkout");
  await dialog
    .getByLabel("How will you know it works?")
    .fill("Reject duplicate charges");
  await dialog
    .getByRole("group", { name: "Billing" })
    .getByText("Edit")
    .click();
  await dialog
    .getByRole("button", { name: "Create feature", exact: true })
    .click();
  await expect(
    dialog.getByRole("heading", { name: "Protect checkout" }),
  ).toBeVisible();
  expect(f.state.feature?.work_ids).toEqual(["work_1"]);
  expect(
    JSON.stringify(f.posts.find((p) => p.path.endsWith("/features"))),
  ).not.toContain(prompt);
  f.workers[0].active_runs = 0;
  await dialog.getByRole("link", { name: "Start building" }).click();
  await page.reload();
  await expect(
    page.getByRole("combobox", { name: "Workspace", exact: true }),
  ).toHaveValue(f.spaces[0].id);
  await expect(profile(page)).toHaveCount(0);
  await requestBox(page).fill("Implement the check");
  await build(page).click();
  await expect(page).toHaveURL(/work=work_3/);
  expect(f.spaces[0].work_ids).toContain("work_3");
  expect(
    f.posts.filter((p) => p.path === "/work-items").at(-1)?.body.workspace_id,
  ).toBe("ws_one");
  expect(f.posts.slice(-2).map((p) => p.path)).toEqual([
    "/projects/A/features",
    "/work-items/work_3/continue",
  ]);
  expect(f.instructions.get("work_3")).toContain(
    "## Feature brief 1 · Protect checkout",
  );
  expect(f.errors).toEqual([]);
});

test("narrow workspaces retain the prompt and agent controls", async ({
  page,
}, info) => {
  const f = await factory(page);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("/app/projects/A/build");
  await expect(requestBox(page)).toHaveCount(0);
  const options = page.getByRole("button", { name: "Advanced options" });
  await options.focus();
  await expect(page.getByRole("tooltip")).toHaveText("Advanced options");
  await options.press("Enter");
  await expect(options).toHaveAttribute("aria-expanded", "true");
  await page.getByLabel("Workspace name").fill("Checkout flows");
  await capture(page, info, "narrow");
  const fits = async () =>
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(320);
  await fits();
  const audit = await new AxeBuilder({ page }).include(".build-page").analyze();
  expect(audit.violations).toEqual([]);
  await createWorkspace(page).click();
  await sendFirst(page);
  await expect(
    page.getByRole("button", { name: "Agent view: Chat" }),
  ).toBeVisible();
  await expect(page).toHaveURL(/work=work_1.*view=conversation/);
  await fits();
  await capture(page, info, "mobile-chat");
  await openWorkspaceDetails(page);
  await bar(page).getByRole("link", { name: "Add agent" }).click();
  await expect(
    page.getByRole("region", { name: "Workspace agents" }),
  ).toContainText(prompt);
  await expect(requestBox(page)).toBeFocused();
  await expect(requestBox(page)).toBeInViewport();
  await capture(page, info, "narrow-detail", false);
  await fits();
  const openNavigation = page.getByRole("button", { name: "Open navigation" });
  const shortcut = page.getByRole("button", {
    name: "Agents in Checkout flows",
  });
  await openNavigation.click();
  await expect(shortcut).toBeVisible();
  await expectSeparateProjectLinks(page);
  await projectLink(page, "Conversations").click();
  await expect(
    page.getByRole("heading", { name: "Conversations", exact: true }),
  ).toBeVisible();
  await openNavigation.click();
  await expectSeparateProjectLinks(page);
  await expect(projectLink(page, "Conversations")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(shortcut).toBeVisible();
  await capture(page, info, "sidebar-phone");
  expect(f.errors).toEqual([]);
});

test("group a previous software chat without starting a run or offering a teammate’s thread", async ({
  page,
}) => {
  const f = await factory(page);
  const past = {
    project_id: "A",
    kind: "software",
    workspace_id: "ws_one",
    file_space: "worktree",
    state: "awaiting_review",
    specification_path: "work-requests/earlier.md",
    created_at: now,
    updated_at: now,
  };
  f.work.push(
    {
      ...past,
      id: "work_1",
      chat_access: "owner",
      latest_attempt_id: "attempt_1",
    },
    {
      ...past,
      id: "work_2",
      chat_access: "outputs",
      latest_attempt_id: "attempt_2",
    },
  );
  f.instructions.set("work_1", "Earlier investigation");
  const privateReads: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/work-items/work_2/instruction"))
      privateReads.push(request.url());
  });
  await page.goto("/app/projects/A/build");
  const recent = page.getByRole("region", { name: "Threads", exact: true });
  await expect(
    recent.getByRole("link", { name: /^Earlier investigation #41/ }),
  ).toHaveAttribute("href", /work=work_1.*view=workspace/);
  await expect(recent.locator('a[href*="work=work_2"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Add existing chat" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("option")).toHaveCount(2);
  await expect(dialog.getByRole("combobox")).toContainText(
    "Earlier investigation",
  );
  await dialog.getByRole("combobox").selectOption("work_1");
  await dialog.getByLabel("Private workspace name").fill("Returns");
  await dialog.getByRole("button", { name: "Add to workspace" }).click();
  await expect(page.getByRole("heading", { name: "Returns" })).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "Workspace agents" })
      .getByRole("link", { name: "Review" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Add existing chat" }),
  ).toHaveCount(0);
  expect(f.posts.map((p) => p.path)).toEqual(["/projects/A/build-spaces"]);
  expect(f.spaces[0].work_ids).toEqual(["work_1"]);
  await projectLink(page, "Workspaces").click();
  await expect(
    recent.getByRole("link", { name: "Returns", exact: true }),
  ).toHaveCount(1);
  await expect(recent).toContainText("Returns");
  await projectLink(page, "Conversations").click();
  await page
    .getByLabel("Filter by workspace")
    .selectOption({ label: "Returns" });
  await expect(page.getByText("Earlier investigation").first()).toBeVisible();
  expect(privateReads).toEqual([]);
  expect(f.errors).toEqual([]);
});

test("a standalone chat stays uncluttered and reachable from Workspaces without losing a draft", async ({
  page,
}, info) => {
  const f = await factory(page);
  const past = {
    id: "work_1",
    project_id: "A",
    kind: "software",
    workspace_id: "ws_one",
    file_space: "worktree",
    state: "awaiting_review",
    chat_access: "owner",
    latest_attempt_id: "attempt_1",
    specification_path: "work-requests/earlier.md",
    created_at: now,
    updated_at: now,
  };
  f.work.push(past);
  f.instructions.set(past.id, "Investigate duplicate orders");
  f.spaces.push({ id: "billing", name: "Billing", work_ids: [] });
  await page.goto("/app/projects/A/build");
  const recent = page.getByRole("region", { name: "Threads", exact: true });
  await expect(recent).toContainText("Investigate duplicate orders");
  await capture(page, info, "recent");
  await recent.getByRole("link", { name: "Chat" }).click();
  await expect(projectLink(page, "Workspaces")).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(
    page
      .getByRole("group", { name: "Agent view" })
      .getByRole("button", { name: "Chat", pressed: true }),
  ).toBeVisible();
  const composer = page.getByRole("textbox", { name: "Message to your agent" });
  await composer.fill("Check the retry first");
  await expectWorkspaceContext(page);
  await expect(
    page.getByRole("button", { name: "Add to workspace" }),
  ).toHaveCount(0);
  await expect(
    page.locator("main").getByRole("link", { name: "All workspaces" }),
  ).toHaveCount(0);
  await projectLink(page, "Workspaces").click();
  await recent.getByRole("link", { name: "Chat" }).click();
  await expect(composer).toHaveValue("Check the retry first");
  expect(f.posts).toEqual([]);
  expect(f.errors).toEqual([]);
});

test("use an idle worker with a required model while the Project Agent runs", async ({
  page,
}) => {
  const f = await factory(page);
  f.workers[0].active_runs = 1;
  f.workers.push({
    ...f.workers[0],
    id: "ws_spare",
    name: "Billing worker",
    active_runs: 0,
    project_agent: false,
  });
  await page.route("**/ui-api/**/capabilities*", (r) =>
    r.fulfill({ json: { can_start: true, requires_agent_selection: true } }),
  );
  const selected = { provider: "codex", model: "example-model" };
  await page.route("**/ui-api/workspaces/ws_spare/models*", (r) =>
    r.fulfill({ json: { workspace_id: "ws_spare", items: [selected] } }),
  );
  await page.goto("/app/projects/A/build");
  await expect(createWorkspace(page)).toBeEnabled();
  await page.getByRole("button", { name: "Use Billing worker" }).click();
  await page.getByRole("button", { name: /^Choose model:/ }).click();
  const model = page.getByRole("combobox", { name: "Model", exact: true });
  await expect(model).toBeEnabled();
  await model.selectOption({ index: 1 });
  await page.keyboard.press("Escape");
  await createWorkspace(page).click();
  await sendFirst(page);
  await expect(taskDetails(page)).toBeVisible();
  expect(f.posts.map((p) => p.path)).toEqual([
    "/work-items",
    "/projects/A/build-spaces",
    "/work-items/work_1/continue",
  ]);
  expect(f.posts[0].body).toMatchObject({
    ...selected,
    workspace_id: "ws_spare",
  });
  expect(f.posts[2].body.instruction).toBe(prompt);
  expect(f.errors).toEqual([]);
});

test("a failed refresh preserves workspace shortcuts until access is denied", async ({
  page,
}) => {
  await page.clock.install();
  const f = await factory(page);
  f.spaces.push({ id: "space_checkout", name: "Checkout", work_ids: [] });
  await page.goto("/app/projects/A/build");
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  const navigation = page.getByRole("navigation", {
    name: "Project navigation",
  });
  const link = navigation.getByRole("link", { name: "Checkout", exact: true });
  await expect(link).toBeVisible();
  let status = 503;
  await page.route("**/ui-api/projects/A/build-spaces", (route) =>
    route.fulfill({
      status,
      json: {
        code: status === 503 ? "STORAGE_UNAVAILABLE" : "NOT_FOUND_OR_FORBIDDEN",
      },
    }),
  );
  await page.clock.fastForward(16000);
  await expect(page.locator("main").getByRole("alert")).toBeVisible();
  await expect(link).toBeVisible();
  status = 403;
  await page.clock.fastForward(16000);
  await expect(link).toHaveCount(0);
  expect(f.errors).toEqual([]);
});

test("switch among workspaces without mixing unsent prompts", async ({
  page,
}, info) => {
  const f = await factory(page);
  const names = [
    "Guest checkout",
    "Order cancellation",
    "Stock reservations",
    "Refunds",
    "Receipt delivery",
    "Payment retries",
    "Delivery tracking",
  ];
  for (const [i, name] of names.entries()) {
    const id = "work_" + i;
    f.spaces.push({ id: "space_" + i, name, work_ids: [id] });
    const updated_at = new Date(
      Date.now() - (i * 8 + 2) * 60 * 1000,
    ).toISOString();
    const task = {
      id,
      project_id: "A",
      kind: "software",
      workspace_id: "ws_one",
      file_space: "worktree",
      state: i === 0 ? "running" : i % 2 ? "awaiting_review" : "completed",
      specification_path: "work-requests/earlier.md",
      created_at: updated_at,
      updated_at,
      chat_access: "owner",
      latest_attempt_id: "attempt_" + i,
    };
    f.work.push(task);
    f.instructions.set(id, "Check the " + name + " API");
  }
  await page.setViewportSize({ width: 1360, height: 962 });
  await page.goto("/app/projects/A/build");
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  const directory = page.getByRole("region", { name: "Threads", exact: true });
  const list = directory.locator(".build-space-link");
  await expect(list).toHaveCount(7);
  await expect(directory.locator(".build-agent")).toHaveCount(7);
  await expect(directory.locator(".build-space-group").nth(1)).toContainText(
    "Awaiting review",
  );
  await expect(
    page.getByRole("region", { name: "Your workspaces" }),
  ).toHaveCount(0);
  const navigation = page.getByRole("navigation", {
    name: "Project navigation",
  });
  for (const name of names) {
    await expect(
      navigation.getByRole("button", { name: "Agents in " + name }),
    ).toBeVisible();
  }
  await capture(page, info, "overview");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(list.first()).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);
  await capture(page, info, "overview-mobile");
  await page.setViewportSize({ width: 1360, height: 962 });
  await nameWorkspace(page, "New project request");
  await profile(page).selectOption("data-science");
  await page.getByLabel("Find a workspace or thread").fill("delivery tracking");
  await expect(list).toHaveCount(1);
  await list.click();
  await expect(requestBox(page)).toHaveValue("");
  await expect(profile(page)).toHaveValue("software");
  await profile(page).selectOption("desktop");
  await requestBox(page).fill("Resume delivery");
  const sidebar = page.getByRole("navigation", { name: "Project navigation" });
  await sidebar.getByRole("link", { name: /Guest checkout/ }).click();
  await expect(requestBox(page)).toHaveValue("");
  await page.goBack();
  await expect(requestBox(page)).toHaveValue("Resume delivery");
  await expect(profile(page)).toHaveValue("desktop");
  await page
    .locator("main")
    .getByRole("link", { name: "All workspaces" })
    .click();
  await page.getByRole("button", { name: "Advanced options" }).click();
  await expect(page.getByLabel("Workspace name", { exact: true })).toHaveValue(
    "New project request",
  );
  await expect(profile(page)).toHaveValue("data-science");
  expect(f.posts).toEqual([]);
  expect(f.errors).toEqual([]);
});

test("the agent picker stays within a four-service workspace and drops the previous run", async ({
  page,
}, info) => {
  const f = await factory(page);
  const space = {
    id: "cancellations",
    name: "Cancel a paid order",
    work_ids: [] as string[],
  };
  f.spaces.push(space);
  const goals = [
    "Orders · cancel a paid order",
    "Billing · refund the payment",
    "Stock · release the reservation",
    "Mail · send a cancellation receipt",
    "Delivery · track a package",
    "Teammate's orders chat",
  ];
  for (const [i, title] of goals.entries()) {
    const id = "work_" + i;
    const task = {
      id,
      project_id: "A",
      kind: "software",
      file_space: "worktree",
      workspace_id: "ws_one",
      state: "running",
      updated_at: now,
      created_at: now,
      specification_path: "work-requests/" + id + ".md",
      chat_access: i === 5 ? "outputs" : "owner",
      latest_attempt_id: "attempt_" + i,
    };
    f.work.push(task);
    f.instructions.set(id, title);
    if (i < 4) space.work_ids.push(id);
  }
  f.spaces.push({ id: "delivery", name: "Tracking", work_ids: ["work_4"] });
  await page.goto(
    "/app/projects/A/work?work=work_0&attempt=attempt_0&view=files",
  );
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  const sidebar = page.getByRole("navigation", { name: "Project navigation" });
  await sidebar.getByRole("link", { name: /Billing.*#42/ }).click();
  await expect(page).toHaveURL(/work=work_1.*view=files/);
  await expect(page).not.toHaveURL(/attempt=/);
  await page
    .getByRole("group", { name: "Agent view" })
    .getByRole("button", { name: "Chat" })
    .click();
  await openWorkspaceDetails(page);
  await bar(page)
    .getByRole("button", { name: /4 agents/ })
    .click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveCount(4);
  await expect(
    menu.getByRole("menuitem", { name: /Billing.*#42/ }),
  ).toHaveAttribute("aria-current", "page");
  await expect(menu).toContainText("release the reservation");
  await expect(menu).not.toContainText("Delivery");
  await expect(menu).not.toContainText("Teammate");
  await capture(page, info, "agents");
  await menu.getByRole("menuitem", { name: /Mail.*#44/ }).click();
  await expect(page).toHaveURL(/work=work_3.*view=conversation/);
  await expectWorkspaceContext(page);
  await openWorkspaceDetails(page);
  await expect(bar(page)).toContainText(space.name);
  expect(f.posts).toEqual([]);
  expect(f.errors).toEqual([]);
});

test("switches the workspace profile in Task settings and preserves the thread", async ({
  page,
}, info) => {
  const f = await factory(page);
  await page.goto("/app/projects/A/build");
  await createWorkspace(page).click();
  await requestBox(page).fill("Check the retry first");
  const settings = page.getByRole("button", {
    name: "Task settings",
    exact: true,
  });
  await settings.press("Enter");
  const choice = page.getByLabel("Workspace profile", { exact: true });
  await expect(choice).toHaveValue("software");
  await choice.selectOption("data-science");
  await expect(choice).toHaveValue("data-science");
  const save = page.getByRole("button", { name: "Save changes" });
  const reviewer = page.getByLabel("Required reviewer", { exact: true });
  await expect(save).toHaveCount(0);
  await reviewer.selectOption("sam");
  await expect(save).toBeEnabled();
  await reviewer.selectOption("");
  await expect(save).toHaveCount(0);
  await capture(page, info, "profile");
  await page.setViewportSize({ width: 360, height: 740 });
  await expect(choice).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(360);
  await capture(page, info, "profile-mobile");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Analysis", exact: true }),
  ).toBeVisible();
  await settings.click();
  await choice.selectOption("desktop");
  await expect(choice).toHaveValue("desktop");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Preview", exact: true }).first(),
  ).toBeVisible();
  await settings.click();
  await choice.selectOption("software");
  await expect(choice).toHaveValue("software");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await expect(requestBox(page)).toHaveValue("Check the retry first");
  expect(f.work).toHaveLength(1);
  expect(
    f.posts
      .filter((p) => p.path.endsWith("/profile"))
      .map((p) => p.body.expected_profile),
  ).toEqual(["software", "data-science", "desktop"]);
  expect(f.posts.some((p) => p.path.endsWith("/continue"))).toBe(false);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(requestBox(page)).toHaveValue("");
  await settings.click();
  await expect(choice).toBeDisabled();
  expect(f.errors).toEqual([]);
});

test("hand off an edited exchange to a new model or another draft on the same worker", async ({
  page,
}, info) => {
  const f = await factory(page);
  const worker = {
    ...f.workers[0],
    id: "ws_billing",
    name: "Billing",
    project_agent: false,
  };
  f.workers.push(worker);
  const existing = {
    project_id: "A",
    kind: "software",
    file_space: "worktree",
    state: "awaiting_review",
    chat_access: "owner",
    controller_id: "maya",
    workspace_id: worker.id,
    provider: "codex",
    model: "first",
    created_at: now,
    updated_at: now,
    specification_path: "work-requests/earlier.md",
  };
  f.work.push(
    { ...existing, id: "work_1", latest_attempt_id: "attempt_1" },
    { ...existing, id: "work_2", latest_attempt_id: "attempt_2" },
    {
      ...existing,
      id: "work_3",
      latest_attempt_id: "attempt_3",
      chat_access: "outputs",
    },
    {
      ...existing,
      id: "work_4",
      latest_attempt_id: "attempt_4",
      workspace_id: "ws_one",
    },
  );
  f.spaces.push({
    id: "orders",
    name: "Orders",
    work_ids: ["work_1", "work_2", "work_3"],
  });
  f.instructions.set("work_1", "Inspect the orders dataset");
  f.instructions.set("work_2", "Check refunds");
  const selection = { provider: "claude", model: "second" };
  await page.route("**/ui-api/workspaces/ws_billing/models*", (r) =>
    r.fulfill({ json: { workspace_id: worker.id, items: [selection] } }),
  );
  await page.route("**/ui-api/work-items/work_1/attempts?*", (r) =>
    r.fulfill({
      json: {
        items: [
          {
            id: "attempt_1",
            workspace_id: worker.id,
            work_item_id: "work_1",
            chat_access: "owner",
            task_id: "task_1",
          },
        ],
      },
    }),
  );
  let historyReads = 0;
  await page.route(
    "**/ui-api/work-items/work_1/attempts/attempt_1/history?*",
    (r) => {
      historyReads++;
      const older = new URL(r.request().url()).searchParams.has("before");
      return r.fulfill({
        json: {
          project_id: "A",
          workspace_id: worker.id,
          page: {
            schema_version: 1,
            next_before: older ? 0 : 3,
            records: [
              { seq: 4, kind: "assistant.message", content: "Use net sales." },
              { seq: 3, kind: "tool.result", content: "private tool log" },
              {
                seq: 2,
                kind: "user.message",
                content:
                  "Workbench presentation: interactive-v1.\nHidden preamble\n\nCurrent request:\nWhich column?",
              },
              {
                seq: 1,
                kind: "assistant.message",
                content: "redacted reply",
                redacted: true,
              },
            ]
              .filter((r) => (older ? r.seq < 3 : r.seq >= 3))
              .map((r) => ({ ...r, episode_id: "task_1" })),
          },
        },
      });
    },
  );
  await page.goto("/app/projects/A/build?space=orders");
  const handoff = page.getByRole("button", {
    name: "Hand off context from #41",
  });
  await expect(handoff).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Add existing chat" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Hand off context from #43" }),
  ).toHaveCount(0);
  expect(historyReads).toBe(0);
  await requestBox(page).fill("Plot the trend");
  await handoff.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("option")).toHaveCount(2);
  await expect(
    dialog.getByRole("textbox", { name: "Context", exact: true }),
  ).toHaveValue("Request\nWhich column?\n\nReply\nUse net sales.");
  await dialog
    .getByRole("textbox", { name: "Context", exact: true })
    .fill("Use net sales only.");
  await capture(page, info, "handoff");
  await dialog.getByRole("button", { name: "Add to draft" }).click();
  await expect(requestBox(page)).toBeFocused();
  await expect(requestBox(page)).toHaveValue(
    /^Plot the trend\n\nContext from #41.*\nUse net sales only\.$/,
  );
  await handoff.click();
  await dialog.getByRole("combobox").selectOption("work_2");
  await dialog.getByRole("button", { name: "Add to draft" }).click();
  await expect(page).toHaveURL(/work=work_2.*view=conversation/);
  await expect(requestBox(page)).toHaveValue(
    /Which column\?\n\nReply\nUse net sales\.$/,
  );
  expect(f.posts).toEqual([]);
  await page.goBack();
  await expect(requestBox(page)).toHaveValue(/only\.$/);
  await profile(page).selectOption("data-science");
  await page.getByRole("button", { name: /Choose model:/ }).click();
  await page
    .getByRole("combobox", { name: "Model", exact: true })
    .selectOption({ index: 1 });
  await page.keyboard.press("Escape");
  await addAgent(page).click();
  await expect(page).toHaveURL(/work=work_5/);
  expect(f.posts.map((p) => p.path)).toEqual([
    "/work-items",
    "/projects/A/build-spaces",
    "/work-items/work_5/continue",
  ]);
  expect(f.posts[0].body).toMatchObject({
    ...selection,
    kind: "data-science",
    workspace_id: worker.id,
  });
  expect(f.instructions.get("work_5")).toContain("Use net sales only.");
  expect(f.instructions.get("work_5")).not.toContain("Which column");
  expect(f.errors).toEqual([]);
});

test("link an existing feature only on request and keep the private prompt out of the link", async ({
  page,
}) => {
  const f = await factory(page);
  f.state.feature = {
    id: "feature_existing",
    project_id: "A",
    owner: "maya",
    brief: 1,
    revision: 4,
    title: "Protect checkout",
    example: "Decline invalid orders",
    stage: "draft",
    work_ids: [],
    services: [],
    test_services: [],
    contracts: [],
    history: [],
    risk: "local",
    updated_at: now,
  };
  await page.goto("/app/projects/A/build");
  await createWorkspace(page).click();
  await sendFirst(page);
  await openWorkspaceDetails(page);
  await bar(page).getByRole("link", { name: "Add agent" }).click();
  expect(f.posts.filter((p) => p.path.endsWith("/features"))).toEqual([]);
  await page.getByRole("button", { name: "Link to feature" }).press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("combobox", { name: "Feature", exact: true })
    .selectOption("feature_existing");
  await dialog.getByRole("button", { name: "Link task" }).click();
  await expect(
    page.getByRole("link", { name: "Feature Protect checkout" }),
  ).toBeVisible();
  expect(f.posts.at(-1)?.body).toEqual({
    action: "link",
    id: "feature_existing",
    revision: 4,
    work: "work_1",
  });
  expect(f.errors).toEqual([]);
});

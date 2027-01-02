import { mockSession } from "./session";
import { test, expect, type Page } from "@playwright/test";
import type { BoardCard } from "../src/features/delivery/board-api";
import type { Feature } from "../src/features/delivery/feature-api";
import type { WorkItem } from "../src/features/work/api";
import type { BuildSpace } from "../src/features/build/api";

const request = "Build a landing page";
const now = new Date().toISOString();

function thread(id: string, overrides: Partial<WorkItem> = {}): WorkItem {
  return {
    id,
    project_id: "shop",
    workspace_id: "ws_agent",
    automatic_worker: true,
    file_space: "worktree",
    kind: "software",
    controller_id: "maya",
    chat_access: "owner",
    state: "awaiting_review",
    latest_attempt_id: "attempt_" + id,
    specification_path: "work-requests/" + id + ".md",
    specification_digest: "a".repeat(64),
    updated_at: now,
    created_at: now,
    ...overrides,
  };
}

const landing = thread("work_landing", { archived: true });

async function openDirectory(
  page: Page,
  work: WorkItem[],
  spaces: BuildSpace[] = [],
  ticket?: { card: Partial<BoardCard>; feature: Partial<Feature> },
) {
  const writes: string[] = [];
  const reads: string[] = [];
  const cards = work.map((item, index) => ({
    id: item.id,
    project_id: "shop",
    number: index + 1,
    stage: item.archived ? "archived" : "review",
    title: item.id === landing.id ? request : undefined,
    revision: 1,
    dependencies: [],
    ...(item.id === landing.id && ticket?.card),
    work: item.id === "handoff" ? { ...item, chat_access: "outputs" } : item,
  }));
  const agent = {
    id: "ws_agent",
    project_id: "shop",
    name: "Project Agent",
    project_agent: true,
    project_worktrees: true,
    state: "RUNNING",
    ready: true,
    agent_kind: "codex",
    active_runs: 0,
  };
  const feature: Feature = {
    id: "feature_landing",
    project_id: "shop",
    revision: 1,
    brief: 1,
    title: request,
    risk: "local",
    owner: "maya",
    example: "Visitors can choose a scene and adjust its volume.",
    services: [],
    contracts: [],
    test_services: [],
    stage: "building",
    work_ids: [landing.id],
    updated_at: now,
    history: [],
    ...ticket?.feature,
  };
  await mockSession(page, {
    id: "maya",
    name: "Maya",
    email: "maya@example.com",
  });
  await page.route("**/ui-api/**", (r) => {
    const path = new URL(r.request().url()).pathname.replace("/ui-api", "");
    if (r.request().method() !== "GET") writes.push(path);
    const reply = (json: unknown) => r.fulfill({ json });
    if (path === "/projects")
      return reply({ items: [{ id: "shop", name: "Shop" }] });
    if (path.endsWith("/members"))
      return reply({
        user_id: "maya",
        items: [{ user_id: "maya", status: "active", role: "member" }],
      });
    if (path.endsWith("/capabilities")) return reply({ can_start: true });
    if (path === "/workspaces") return reply({ items: [agent] });
    if (path.endsWith("/models"))
      return reply({ workspace_id: agent.id, items: [] });
    if (path.endsWith("/build-spaces")) return reply({ items: spaces });
    if (path === "/projects/shop/features")
      return reply({
        items: work.some((item) => item.id === landing.id) ? [feature] : [],
      });
    if (path === "/board") return reply({ items: cards });
    if (path === "/work-items") return reply({ items: work });
    const item = work.find((w) => w.id === path.split("/")[2]);
    if (item) {
      if (path.endsWith("/instruction")) {
        reads.push(item.id);
        return reply({
          work_item_id: item.id,
          project_id: item.project_id,
          instruction: item.id === landing.id ? request : "Inspect " + item.id,
        });
      }
      if (path.endsWith("/attempts"))
        return reply({
          items: [
            {
              id: item.latest_attempt_id,
              work_item_id: item.id,
              workspace_id: item.workspace_id,
              state: "completed",
              created_at: now,
              updated_at: now,
            },
          ],
        });
      if (path.endsWith("/" + item.id)) return reply(item);
    }
    return reply({ items: [] });
  });
  await page.goto("/app/projects/shop/build");
  return {
    threads: page.getByRole("region", { name: "Threads", exact: true }),
    search: page.getByLabel("Find a workspace or thread"),
    feature,
    reads,
    writes,
  };
}

test("returning from a workspace keeps a single copy of each thread", async ({
  page,
}) => {
  const item = thread("orders", { kind: "data-science", file_space: "worker" });
  const { threads } = await openDirectory(
    page,
    [item, thread("invoices", { state: "running" })],
    [{ id: "space_orders", name: "Orders", work_ids: [item.id, "invoices"] }],
  );
  const main = page.getByRole("main");
  const agents = main.getByRole("region", { name: "Workspace agents" });
  const title = main.getByRole("link", { name: /^Inspect orders #1/ });
  for (let visit = 0; visit < 2; visit++) {
    await threads.getByRole("link", { name: "Orders", exact: true }).click();
    await expect(agents).toContainText("Inspect orders");
    await expect(threads).toHaveCount(0);
    await main.getByRole("link", { name: "All workspaces" }).click();
    await expect(threads).toContainText("Inspect orders");
    await expect(agents).toHaveCount(0);
    await expect(title).toHaveCount(1);
    await expect(
      main.getByRole("link", { name: /^Inspect invoices #2/ }),
    ).toHaveCount(1);
    await expect(
      main.getByRole("link", { name: /^Review Inspect orders/ }),
    ).toHaveCount(1);
  }
  const chat = main.getByRole("link", {
    name: "Chat with Inspect orders · #1",
  });
  await chat.focus();
  await page.keyboard.press("Tab");
  const files = main.getByRole("link", {
    name: "Files for Inspect orders · #1",
  });
  await expect(files).toBeFocused();
  await files.press("Enter");
  await expect(page).toHaveURL(/work=orders.*view=files/);
});

test("an archived Project Agent thread opens directly without a workspace or restore", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 760 });
  const { threads, search, writes } = await openDirectory(page, [landing]);
  const title = threads.getByRole("link", { name: /^Build a landing page #1/ });
  await expect(title).toContainText("Project Agent");
  await expect(title).toContainText("Archived");
  await expect(threads).toContainText(/awaiting review/i);
  await expect(
    threads.getByRole("button", { name: "All", pressed: true }),
  ).toBeVisible();
  await expect(
    threads.getByRole("link", { name: /^Review Build/ }),
  ).toHaveAttribute("href", /work=work_landing.*view=review/);
  await expect(
    threads.getByRole("link", { name: /^Chat with Build/ }),
  ).toHaveAttribute("href", /work=work_landing.*view=conversation/);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
  if (process.env.BUILD_SCREENSHOTS)
    await page.screenshot({
      path: test.info().outputPath("directory-phone.png"),
      fullPage: true,
    });
  await search.fill(" #1 ");
  await expect(title).toBeVisible();
  await title.press("Enter");
  await expect(page).toHaveURL(
    /\/shop\/work\?.*work=work_landing.*view=workspace/,
  );
  await expect(page.getByRole("group", { name: "Agent view" })).toBeVisible();
  expect(writes).toEqual([]);
});

test("the workspace list and sidebar both show archived chats alongside active threads", async ({
  page,
}, info) => {
  const draft = thread("untitled", {
    archived: true,
    state: "draft",
    latest_attempt_id: "",
    specification_path: "",
  });
  const running = thread("checkout", { state: "running" });
  const review = thread("orders", {
    kind: "data-science",
    file_space: "worker",
  });
  const { threads, writes } = await openDirectory(
    page,
    [landing, draft, running, review],
    [
      {
        id: "space_new",
        name: "New workspace",
        work_ids: [draft.id, running.id, review.id],
      },
    ],
  );
  const workspace = threads
    .locator(".build-space-group")
    .filter({ hasText: "New workspace" });
  const standalone = threads
    .locator(".build-space-group")
    .filter({ hasText: "Standalone chats" });
  const draftLink = workspace.getByRole("link", {
    name: /^Untitled conversation #2 .*Archived/,
  });
  const archivedLink = standalone.getByRole("link", {
    name: /^Build a landing page #1 .*Archived/,
  });
  await expect(draftLink).toHaveAttribute(
    "href",
    /work=untitled.*view=conversation/,
  );
  await expect(archivedLink).toHaveAttribute(
    "href",
    /work=work_landing.*view=workspace/,
  );
  await expect(workspace.locator(".build-agent-title")).toContainText([
    "Inspect checkout",
    "Inspect orders",
    "Untitled conversation",
  ]);
  const filters = threads.getByRole("group", { name: "Filter threads" });
  await filters.getByRole("button", { name: "Active" }).press("Enter");
  await expect(draftLink).toHaveCount(0);
  await expect(archivedLink).toHaveCount(0);
  await expect(workspace).toContainText("Inspect checkout");
  await filters.getByRole("button", { name: "Archived (2)" }).press("Space");
  await expect(draftLink).toBeVisible();
  await expect(archivedLink).toBeVisible();
  await expect(workspace).not.toContainText("Inspect checkout");
  await filters.getByRole("button", { name: "All" }).click();
  await expect(workspace).toContainText("Inspect checkout");
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  const nav = page.getByRole("navigation", { name: "Project navigation" });
  const shortcut = nav.getByRole("link", {
    name: /Build a landing page #1 .*Archived/,
  });
  await expect(shortcut).toBeVisible();
  const toggle = nav.getByRole("button", { name: "Agents in New workspace" });
  const grouped = nav.getByRole("link", {
    name: /Untitled conversation #2 .*Archived/,
  });
  await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(grouped).toHaveAttribute(
    "href",
    /work=untitled.*view=conversation/,
  );
  await toggle.press("Space");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(grouped).toBeHidden();
  await toggle.press("Enter");
  await expect(grouped).toBeVisible();
  await expect(nav.locator(".space-tree-children a")).toHaveText([
    "Inspect checkout",
    "Inspect orders",
    "Untitled conversation",
  ]);
  await expect(nav.getByRole("link", { name: /Add agent/ })).toHaveCount(0);
  await expect(shortcut).toHaveCount(1);
  if (process.env.BUILD_SCREENSHOTS)
    await page.screenshot({ path: info.outputPath("archived.png") });
  await workspace
    .getByRole("link", { name: "New workspace", exact: true })
    .click();
  const agents = page.getByRole("region", { name: "Workspace agents" });
  await expect(agents).toContainText("Untitled conversation");
  await expect(agents).toContainText("Inspect checkout");
  await expect(
    page.getByRole("button", { name: "Add agent", exact: true }),
  ).toBeVisible();
  await nav.getByRole("link", { name: "Conversations", exact: true }).click();
  await expect(page).toHaveURL(/shop\/conversations/);
  await expect(shortcut).toBeVisible();
  await page.setViewportSize({ width: 375, height: 760 });
  await page.getByRole("button", { name: "Open navigation" }).click();
  await expect(shortcut).toBeVisible();
  if (process.env.BUILD_SCREENSHOTS)
    await page.screenshot({
      path: info.outputPath("archived-phone.png"),
      animations: "disabled",
    });
  await shortcut.click();
  await expect(page).toHaveURL(/work=work_landing.*view=workspace/);
  expect(writes).toEqual([]);
});

test("threads and workspaces share search across pages and archive, respecting handoffs", async ({
  page,
}) => {
  const work = [
    landing,
    thread("orders"),
    ...Array.from({ length: 8 }, (_, i) => thread("task_" + i)),
    thread("invoice"),
    thread("handoff"),
    thread("teammate", { chat_access: "outputs" }),
    thread("audit", { chat_access: "audit" }),
    thread("research", { kind: "research" }),
  ];
  const { threads, search, reads, writes } = await openDirectory(page, work, [
    { id: "space_returns", name: "Refunds", work_ids: ["orders"] },
  ]);
  const named = threads
    .locator(".build-space-group")
    .filter({ hasText: "Refunds" });
  const orders = threads.getByRole("link", { name: /^Inspect orders #2/ });
  await expect(
    named.getByRole("link", { name: /^Inspect orders #2/ }),
  ).toBeVisible();
  await expect(orders).not.toContainText("Refunds");
  await expect(threads).not.toContainText(request);
  await expect(
    threads.getByRole("button", { name: "Show more (8 of 11)" }),
  ).toBeVisible();
  expect(reads).not.toContain("invoice");
  const archived = threads.getByRole("button", { name: "Archived (1)" });
  await archived.press("Enter");
  await expect(threads).toContainText(request);
  await expect(orders).toHaveCount(0);
  await threads.getByRole("button", { name: "All", exact: true }).click();
  await expect(orders).toBeVisible();
  await search.fill("LANDING page");
  await expect(threads).toContainText(request);
  await expect(threads.getByText("Archived", { exact: true })).toBeVisible();
  await threads.getByRole("button", { name: "Active", exact: true }).click();
  await expect(threads.getByRole("status")).toHaveText(
    "No matching workspaces or threads.",
  );
  await archived.click();
  await expect(threads).toContainText(request);
  await threads.getByRole("button", { name: "All", exact: true }).click();
  await search.fill("work_landing");
  await expect(threads).toContainText(request);
  await search.fill("inspect invoice");
  await expect(
    threads.getByRole("link", { name: /^Inspect invoice/ }),
  ).toHaveAttribute("href", /work=invoice.*view=workspace/);
  for (const query of ["refunds", "space_returns"]) {
    await search.fill(query);
    await expect(named.getByRole("link", { name: /Refunds/ })).toHaveAttribute(
      "href",
      /space=space_returns/,
    );
    await expect(orders).toBeVisible();
  }
  await search.fill("unrelated");
  await expect(threads.getByRole("status")).toHaveText(
    "No matching workspaces or threads.",
  );
  expect(reads).toContain("invoice");
  expect(
    reads.filter((id) =>
      ["handoff", "teammate", "audit", "research"].includes(id),
    ),
  ).toEqual([]);
  expect(writes).toEqual([]);
});

test("an empty project offers a first build and no archive filter", async ({
  page,
}) => {
  const { threads } = await openDirectory(page, []);
  await expect(threads.getByRole("status")).toHaveText("No threads yet.");
  await expect(threads.getByRole("button", { name: /Archived/ })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("button", { name: "Create workspace", exact: true }),
  ).toBeEnabled();
});

test("review opens on AI review and switches to the full diff with ticket and display options in drawers", async ({
  page,
}) => {
  const { threads, writes } = await openDirectory(page, [landing]);
  const patches: string[] = [];
  const reason =
    "Trivy needs an isolated project reader. This runtime does not provide one. Retry when a reader is available.";
  const version = "a".repeat(64);
  let retries = 0;
  await page.route(
    "**/ui-api/projects/shop/checkouts/work_landing/security",
    (r) => {
      const body = r.request().postDataJSON();
      expect(body).toEqual({
        version,
        attempt: landing.latest_attempt_id,
        ...(body.refresh ? { refresh: true } : {}),
      });
      if (body.refresh) {
        retries++;
        return r.fulfill({ json: { version, status: "running" } });
      }
      return r.fulfill({
        json: retries
          ? { version, status: "complete" }
          : { version, status: "unavailable", skipped: [reason] },
      });
    },
  );
  await page.route(
    "**/ui-api/projects/shop/checkouts/work_landing/repository",
    (r) => {
      const input = r.request().postDataJSON().review;
      expect(input.action).toBe("approval-preview");
      if (input.path) patches.push(input.path);
      return r.fulfill({
        json: {
          review: {
            version: "a".repeat(64),
            files: [
              { path: "app.js", status: "A" },
              { path: "index.html", status: "A" },
              { path: "style.css", status: "A" },
            ],
            repositories: [
              {
                name: "",
                pending: true,
                head: "a".repeat(40),
                target: "b".repeat(40),
                tree: "c".repeat(40),
              },
            ],
            uncommitted: true,
            patch: input.path
              ? "--- /dev/null\n+++ b/" +
                input.path +
                "\n@@ -0,0 +1 @@\n+Hello world"
              : undefined,
          },
        },
      });
    },
  );
  const review = threads.getByRole("link", { name: /^Review Build/ });
  await expect(review).toBeVisible();
  const capture = async (name: string) => {
    if (process.env.REVIEW_SCREENSHOTS)
      await page.screenshot({
        path: test.info().outputPath(name + ".png"),
        animations: "disabled",
      });
  };
  await capture("workspace");
  await review.press("Enter");
  const desk = page.getByRole("region", { name: "Worktree review" });
  const overview = desk.getByRole("region", { name: "AI review" });
  const ai = desk.getByRole("button", { name: "AI review" });
  const diff = desk.getByRole("button", { name: "Full diff" });
  await expect(ai).toHaveAttribute("aria-pressed", "true");
  await expect(overview).toContainText("3 files changed");
  const security = overview.getByRole("region", { name: "Security" });
  await expect(security).toContainText("Scan unavailable");
  await expect(security.getByText(reason)).toBeVisible();
  await expect(desk.getByRole("button", { name: /^Security/ })).toHaveCount(0);
  await expect(desk.getByRole("button", { name: "View report" })).toHaveCount(
    0,
  );
  const retry = security.getByRole("button", { name: "Retry scan" });
  await expect(retry).toBeEnabled();
  await expect(overview).toContainText("Checks incomplete");
  await expect(
    overview.getByRole("button", { name: "Ask an agent" }),
  ).toBeVisible();
  await expect(
    desk.getByRole("region", { name: "Changes", exact: true }),
  ).toBeHidden();
  for (const width of [1280, 360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(diff).toBeInViewport({ ratio: 1 });
    await expect(
      desk.getByRole("button", { name: "Finish review" }),
    ).toBeInViewport({ ratio: 1 });
    expect(
      await overview.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await retry.scrollIntoViewIfNeeded();
    await expect(retry).toBeInViewport({ ratio: 1 });
    await capture("overview-" + width);
  }
  expect(patches).toEqual([]);
  await retry.press("Enter");
  const rescan = overview.getByRole("button", { name: "Rescan" });
  await expect(overview).toContainText("Scanning…");
  await expect(rescan).toBeDisabled();
  await expect(overview).not.toContainText(reason);
  await expect(security).toContainText("Scan complete");
  await expect(security).toContainText("No findings");
  await expect(
    security.getByRole("button", { name: "View report" }),
  ).toHaveCount(0);
  await expect(rescan).toBeEnabled();
  expect(retries).toBe(1);
  await overview.getByRole("button", { name: /app.js/ }).press("Enter");
  await expect(desk.getByRole("article", { name: "app.js" })).toBeInViewport();
  await expect(
    desk.getByRole("button", { name: "Collapse app.js" }),
  ).toBeFocused();
  await expect(diff).toHaveAttribute("aria-pressed", "true");
  await ai.press("Enter");
  await expect(overview).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await diff.press("Enter");
  await expect(overview).toBeHidden();
  await expect(
    desk.getByRole("heading", { name: "0 of 3 files viewed" }),
  ).toBeVisible();
  await expect(desk.getByText("app.js").last()).toBeVisible();
  await expect(
    page.getByText(
      /Proposed changes|Add to workspace|All workspaces|Open feature|Latest handoff/,
    ),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^(Split|Refresh review)$/ }),
  ).toHaveCount(0);
  for (const width of [1280, 680, 360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    if (width === 680)
      await page.getByRole("button", { name: "Switch to light theme" }).click();
    const header = page.locator(".conversation-thread-heading");
    const details = header.getByRole("button", {
      name: "Task details for ticket #1",
    });
    await expect(details).toBeInViewport({ ratio: 1 });
    await expect(details).toHaveText(width < 640 ? "#1" : "Ticket #1", {
      useInnerText: true,
    });
    await expect(details).toHaveAttribute("aria-haspopup", "dialog");
    await expect(header).not.toContainText(/Project Agent|Codex/);
    const title = await header
      .getByRole("heading", { name: request })
      .boundingBox();
    const ticket = await details.boundingBox();
    expect(ticket!.height).toBeGreaterThanOrEqual(32);
    expect(ticket!.y + ticket!.height / 2).toBeCloseTo(
      title!.y + title!.height / 2,
      0,
    );
    await capture("diff-" + width);
    await details.focus();
    await expect(page.getByRole("tooltip")).toHaveText(
      "Task details for ticket #1",
    );
    await details.press("Enter");
    const sheet = page.getByRole("dialog", { name: request });
    await expect(
      sheet.getByRole("link", { name: "Open ticket #1" }),
    ).toHaveAttribute("href", /team\?work=work_landing/);
    await expect(
      sheet.getByRole("link", { name: /Open feature/ }),
    ).toHaveAttribute("href", /team\?feature=feature_landing/);
    await expect(sheet.getByRole("region", { name: "CI checks" })).toHaveCount(
      0,
    );
    await expect(sheet).toContainText("Visitors can choose a scene");
    await expect(
      sheet.getByRole("button", { name: "Review app.js" }),
    ).toBeVisible();
    await capture("details-" + width);
    await sheet.getByRole("button", { name: "Brief 1" }).click();
    await expect(
      page.getByRole("heading", { name: /Brief 1 · Build/ }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet.getByRole("button", { name: "Brief 1" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(details).toBeFocused();
    const settings = page.getByRole("button", {
      name: "Task settings",
      exact: true,
    });
    await settings.press("Enter");
    const options = page.getByRole("region", { name: "Review settings" });
    await expect(
      options.getByRole("button", { name: "Refresh review" }),
    ).toBeVisible();
    await expect(
      options.getByRole("button", { name: "Split", exact: true }),
    ).toBeVisible();
    await expect(options.getByText("Uncommitted changes")).toBeVisible();
    await capture("settings-" + width);
    await page.keyboard.press("Escape");
    await expect(settings).toBeFocused();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }
  expect(writes).toEqual([]);
});

async function reviewWithComments(page: Page, extraFiles = 0) {
  const item = { ...landing };
  const { threads, writes, feature } = await openDirectory(page, [item]);
  const version = "b".repeat(64);
  const path = "assets/scenes/night.webp";
  const files = [
    path,
    "app.js",
    "index.html",
    "auth/session.ts",
    "styles.css",
    "tests/audio.spec.js",
    "assets/fonts/body.ttf",
    ...Array.from(
      { length: extraFiles },
      (_, i) => "assets/icon-" + i + ".svg",
    ),
  ].map((path) => ({ path, status: "A" }));
  const first = "Could the night scene be brighter?";
  const second = "Try a little more contrast.";
  const comment = (id: string, path: string, text: string) => ({
    id,
    path,
    version,
    attempt: landing.latest_attempt_id,
    messages: [{ text, author: "operator", at: now }],
  });
  const notes = [
    comment("one", path, first),
    comment("two", path, second),
    comment("three", "app.js", "Check the mute button."),
  ];
  const scope = "**/ui-api/projects/shop/checkouts/work_landing/";
  await page.route(scope + "security", (r) =>
    r.fulfill({ json: { version, status: "complete", verified: ["app.js"] } }),
  );
  await page.route(scope + "discussion", (r) =>
    r.fulfill({ json: { items: notes } }),
  );
  await page.route(scope + "repository", (r) => {
    const review = r.request().postDataJSON().review;
    expect(review.action).toBe("approval-preview");
    if (review.file_side)
      return r.fulfill({
        json: {
          review: {
            version,
            file: {
              path: review.path,
              content:
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=",
            },
          },
        },
      });
    return r.fulfill({
      json: {
        review: {
          version,
          files,
          uncommitted: true,
          patch: review.path
            ? review.path === path
              ? "Binary files /dev/null and b/" + path + " differ"
              : "--- /dev/null\n+++ b/" +
                review.path +
                "\n@@ -0,0 +1 @@\n+" +
                (review.path === "app.js"
                  ? "const sound = true;"
                  : "otherFile()") +
                "\n"
            : undefined,
        },
      },
    });
  });
  await threads.getByRole("link", { name: /^Review Build/ }).click();
  const desk = page.getByRole("region", { name: "Worktree review" });
  await desk.getByRole("button", { name: "Full diff" }).click();
  const file = desk.getByRole("article", { name: path });
  const count = file.getByRole("button", { name: "Open 2 threads on " + path });
  await expect(count).toBeVisible();
  const capture = async (name: string) => {
    if (process.env.REVIEW_SCREENSHOTS)
      await page.screenshot({
        path: test.info().outputPath(name + ".png"),
        animations: "disabled",
      });
  };
  return {
    desk,
    file,
    count,
    first,
    second,
    writes,
    capture,
    scope,
    version,
    item,
    feature,
  };
}

test("a file's comment count opens just its threads and preserves separate drafts", async ({
  page,
}) => {
  const { file, count, first, second, desk, writes, capture } =
    await reviewWithComments(page);
  await expect(file.getByText(first)).toHaveCount(0);
  await expect(file.getByText(second)).toHaveCount(0);
  await capture("comments-closed");
  await count.press("Enter");
  const panel = desk.getByRole("complementary", { name: "Review discussion" });
  await expect(panel.getByRole("button", { name: "Open 2" })).toBeVisible();
  await expect(panel.getByText("Check the mute button.")).toHaveCount(0);
  await expect(panel.getByText(first)).toBeVisible();
  await expect(
    panel.getByRole("button", { name: "Reply", exact: true }),
  ).toHaveCount(1);
  await panel.getByText(second).click();
  await expect(
    panel.getByRole("button", { name: /Could the night/ }),
  ).toHaveAttribute("aria-expanded", "false");
  await capture("file-comments");
  const draft = panel.getByLabel("Review comment", { exact: true });
  await draft.fill("File note");
  await panel.getByRole("button", { name: "Show all discussions" }).click();
  await expect(panel.getByRole("button", { name: "Open 3" })).toBeVisible();
  await expect(draft).toHaveValue("");
  await draft.fill("General thought");
  await count.click();
  await expect(draft).toHaveValue("File note");
  await page.setViewportSize({ width: 360, height: 770 });
  await capture("discussion-phone");
  await panel.getByRole("button", { name: "Close discussion" }).click();
  await expect(count).toBeVisible();
  await desk.getByRole("button", { name: "Discussion 3" }).click();
  await expect(draft).toHaveValue("General thought");
  expect(writes).toEqual([]);
});

test("discussion links reveal the file alongside the thread and keep the draft", async ({
  page,
}) => {
  const { desk, writes, capture } = await reviewWithComments(page);
  const file = desk.getByRole("article", { name: "app.js", exact: true });
  const collapse = file.getByRole("button", { name: "Collapse app.js" });
  const panel = desk.getByRole("complementary", { name: "Review discussion" });
  const link = panel.getByRole("button", { name: "app.js", exact: true });
  const draft = panel.getByLabel("Review comment", { exact: true });
  const discussion = desk.getByRole("button", { name: "Discussion 3" });
  await collapse.click();
  await discussion.click();
  await draft.fill("Check the audio controls");
  await link.press("Enter");
  await expect(collapse).toBeInViewport();
  await expect(link).toBeInViewport();
  await expect(discussion).toHaveAttribute("aria-pressed", "true");
  await expect(draft).toHaveValue("Check the audio controls");
  await capture("discussion-link");
  await page.setViewportSize({ width: 375, height: 760 });
  await discussion.click();
  await expect(file).toBeHidden();
  await link.click();
  await expect(collapse).toBeInViewport();
  await expect(link).toBeInViewport();
  await expect(draft).toHaveValue("Check the audio controls");
  await capture("discussion-link-phone");
  await panel.getByRole("button", { name: "Close discussion" }).click();
  await expect(panel).toBeHidden();
  await expect(collapse).toBeInViewport();
  expect(writes).toEqual([]);
});

test("the file view switch stays at the bottom of both lists on narrow screens", async ({
  page,
}) => {
  const { desk, capture, writes } = await reviewWithComments(page);
  const rail = desk.getByRole("complementary", { name: "Changed files" });
  const view = rail.getByRole("group", { name: "File view" });
  const all = view.getByRole("button", { name: "All files" });
  const suggested = view.getByRole("button", { name: "Suggested" });
  const filter = rail.getByRole("textbox", { name: "Filter changed files" });
  await page.setViewportSize({ width: 880, height: 510 });
  await expect(view).toBeInViewport({ ratio: 1 });
  const footer = await view.boundingBox();
  await rail
    .getByRole("button", { name: /tests\/audio.spec.js/ })
    .scrollIntoViewIfNeeded();
  expect(await view.boundingBox()).toEqual(footer);
  await capture("file-view-narrow");
  await filter.fill("session");
  await suggested.click();
  await expect(view).toBeInViewport({ ratio: 1 });
  expect(await view.boundingBox()).toEqual(footer);
  await capture("suggested-narrow");
  await all.click();
  await expect(filter).toHaveValue("session");
  await page.setViewportSize({ width: 360, height: 740 });
  const panels = desk.getByRole("group", { name: "Review panels" });
  await panels.getByRole("button", { name: "Files" }).click();
  await capture("file-view-phone");
  await suggested.press("Enter");
  await expect(suggested).toBeFocused();
  await expect(suggested).toHaveAttribute("aria-pressed", "true");
  await expect(view).toBeInViewport({ ratio: 1 });
  await capture("suggested-phone");
  await rail.getByRole("button", { name: /auth\/session.ts/ }).click();
  await expect(
    desk.getByRole("article", { name: "auth/session.ts" }),
  ).toBeVisible();
  await panels.getByRole("button", { name: "Suggested" }).click();
  await all.click();
  await expect(filter).toHaveValue("session");
  await expect(all).toHaveAttribute("aria-pressed", "true");
  expect(writes).toEqual([]);
});

test("viewed progress follows the file view while Finish review covers every change", async ({
  page,
}) => {
  const { desk, writes, capture } = await reviewWithComments(page);
  const view = desk.getByRole("group", { name: "File view" });
  const progress = desk.getByRole("progressbar");
  await desk.getByLabel("Viewed assets/fonts/body.ttf").check();
  await expect(progress).toHaveAttribute("value", "1");
  await expect(progress).toHaveAttribute("max", "7");
  const finish = page.getByRole("dialog", { name: "Finish review" });
  await desk.getByRole("button", { name: "Finish review" }).click();
  await finish
    .getByLabel(/What did you verify/)
    .fill("Check the audio controls.");
  await finish
    .getByRole("button", { name: "Show suggested files" })
    .press("Enter");
  await expect(finish).toBeHidden();
  await expect(progress).toHaveAccessibleName("Suggested files viewed");
  await expect(progress).toHaveAttribute("value", "0");
  await expect(progress).toHaveAttribute("max", "3");
  await desk
    .getByRole("region", { name: "Suggested files" })
    .getByRole("button", { name: /app\.js/ })
    .click();
  await desk.getByLabel("Viewed app.js").check();
  await expect(
    desk.getByRole("heading", { name: "1 of 3 suggested files viewed" }),
  ).toBeVisible();
  await expect(progress).toHaveAttribute("value", "1");
  await capture("suggested-progress");
  await desk.getByRole("button", { name: "Finish review" }).click();
  await expect(finish).toContainText("Approval covers all 7 files");
  await expect(finish.getByLabel(/What did you verify/)).toHaveValue(
    "Check the audio controls.",
  );
  await expect(
    finish.getByRole("button", { name: "Show suggested files" }),
  ).toHaveCount(0);
  await expect(finish).not.toContainText(/files viewed/i);
  await expect(
    finish.getByRole("button", { name: "Approve", exact: true }),
  ).toBeEnabled();
  await page.keyboard.press("Escape");
  await view.getByRole("button", { name: "All files" }).click();
  await expect(
    desk.getByRole("heading", { name: "2 of 7 files viewed" }),
  ).toBeVisible();
  await expect(progress).toHaveAttribute("value", "2");
  await expect(progress).toHaveAttribute("max", "7");
  expect(writes).toEqual([]);
});

test("reviewers can hide priorities, follow a test and return to a changed revision", async ({
  page,
}) => {
  const { desk, writes, scope, feature } = await reviewWithComments(page);
  const files = [
    {
      path: "src/reserve.ts",
      status: "M",
      fingerprint: "1".repeat(64),
      added: 130,
      deleted: 4,
    },
    { path: "tests/reserve.test.ts", status: "A", fingerprint: "2".repeat(64) },
    { path: "readme.md", status: "M", fingerprint: "3".repeat(64) },
  ];
  let version = "c".repeat(64);
  feature.history.push({
    action: "fail",
    brief: feature.brief,
    note: "Booking failed in `src/reserve.ts`.",
    actor: "maya",
    at: now,
  });
  await page.route(scope + "repository", (route) => {
    const { path } = route.request().postDataJSON().review;
    return route.fulfill({
      json: {
        review: {
          version,
          files,
          uncommitted: true,
          patch: path
            ? "--- a/" +
              path +
              "\n+++ b/" +
              path +
              "\n@@ -1 +1 @@\n-before\n+after\n"
            : undefined,
        },
      },
    });
  });
  await page.route(scope + "security", (r) =>
    r.fulfill({ json: { version, status: "complete" } }),
  );
  await page.reload();
  await desk.getByRole("button", { name: "Full diff" }).click();
  const rail = desk.getByRole("complementary", { name: "Changed files" });
  const suggested = rail.getByRole("button", {
    name: "Suggested",
    exact: true,
  });
  await suggested.click();
  const row = rail.getByRole("button", { name: /src\/reserve\.ts/ });
  await expect(row).toContainText("4/5");
  await expect(row).toContainText("Named in the failed test");
  await page.getByRole("button", { name: "Task settings" }).click();
  await page.getByLabel("Show priority ratings").uncheck();
  await page.keyboard.press("Escape");
  await expect(row).not.toContainText("/5");
  await expect(row).toContainText("Named in the failed test");
  const source = desk.getByRole("article", { name: "src/reserve.ts" });
  await source.getByText("Test feedback").click();
  await expect(source).toContainText("Booking failed");
  await source.getByText("Related changes (1)").click();
  await source.getByRole("button", { name: "tests/reserve.test.ts" }).click();
  const testFile = desk.getByRole("article", { name: "tests/reserve.test.ts" });
  await expect(testFile).toBeInViewport();
  await testFile
    .getByRole("button", { name: "Back to src/reserve.ts" })
    .click();
  await expect(suggested).toHaveAttribute("aria-pressed", "true");
  await expect(source).toBeInViewport();
  await desk.getByLabel("Viewed src/reserve.ts").check();
  await expect(row).toContainText("Named in the failed test");
  files[1].fingerprint = "4".repeat(64);
  version = "d".repeat(64);
  await page.reload();
  await desk.getByRole("button", { name: "Full diff" }).click();
  await expect(desk.getByLabel("Viewed src/reserve.ts")).toBeChecked();
  await expect(rail).not.toContainText("/5");
  await rail.getByLabel("Changed since your last review (1)").check();
  await expect(source).toHaveCount(0);
  await expect(testFile).toBeVisible();
  await desk.getByLabel("Viewed tests/reserve.test.ts").check();
  await expect(
    rail.getByLabel("Changed since your last review (1)"),
  ).toBeChecked();
  expect(writes).toEqual([]);
});

test("local review does not bypass a human feature test already in progress", async ({
  page,
}) => {
  const { desk, feature, writes } = await reviewWithComments(page);
  feature.stage = "testing";
  await page.reload();
  await desk.getByRole("button", { name: "Finish review" }).click();
  const finish = page.getByRole("dialog", { name: "Finish review" });
  await expect(
    finish.getByRole("button", { name: "Approve", exact: true }),
  ).toBeDisabled();
  await expect(
    finish.getByRole("link", { name: "Open linked feature" }),
  ).toHaveAttribute("href", /team\?feature=feature_landing/);
  await expect(finish.getByRole("link", { name: /Open terminal/ })).toHaveCount(
    0,
  );
  expect(writes).toEqual([]);
});

test("Finish review waits for linked builds when the project requires CI", async ({
  page,
}) => {
  await page.clock.install();
  const { desk, feature, writes, scope, version } =
    await reviewWithComments(page);
  const source = { name: "landing", commit: "a".repeat(40) };
  const target = { name: "main", commit: "b".repeat(40) };
  await page.route(scope + "repository", (r) =>
    r.fulfill({
      json: {
        review: {
          version,
          commits_ahead: 1,
          files: [{ path: "app.js", status: "M", repo: "web" }],
          repositories: [
            {
              name: "web",
              pending: true,
              head: source.commit,
              branch: target.name,
              target: target.commit,
            },
          ],
        },
      },
    }),
  );
  const link = { connection_id: "code", number: 73 };
  feature.reviews = { web: link };
  feature.review_links_confirmed = true;
  let ci = "pending";
  await page.route("**/ui-api/projects/shop/features", (r) =>
    r.fulfill({ json: { review_policy: "require_ci", items: [feature] } }),
  );
  await page.route(
    "**/ui-api/projects/shop/features/feature_landing/reviews",
    (r) =>
      r.fulfill({
        json: {
          revision: feature.revision,
          items: [
            {
              name: "web",
              link,
              match: "no_candidate",
              review: { ci, state: "open", source, target },
            },
          ],
        },
      }),
  );
  await page.reload();
  await desk.getByRole("button", { name: "Finish review" }).click();
  const finish = page.getByRole("dialog", { name: "Finish review" });
  const approve = finish.getByRole("button", { name: "Approve", exact: true });
  await expect(finish).toContainText("Waiting for linked CI builds to pass");
  await expect(approve).toBeDisabled();
  ci = "failed";
  await page.clock.fastForward(16000);
  await expect(finish).toContainText("A CI build failed");
  await expect(approve).toBeDisabled();
  ci = "passed";
  await page.clock.fastForward(16000);
  await expect(approve).toBeEnabled();
  expect(writes).toEqual([]);
});

test("Finish review can approve 100 unviewed files with failed CI and no feature test", async ({
  page,
}) => {
  const { desk, feature, item, version, scope, capture, writes } =
    await reviewWithComments(page, 93);
  const attempt = item.latest_attempt_id!;
  const actions: unknown[] = [];
  const link = { connection_id: "code", number: 73 };
  feature.reviews = { web: link };
  let ciReads = 0;
  await page.route("**/ui-api/projects/shop/members", (r) =>
    r.fulfill({
      json: {
        user_id: "maya",
        can_manage: true,
        items: [{ user_id: "maya", status: "active", role: "admin" }],
      },
    }),
  );
  await page.route("**/ui-api/projects/shop/features", (r) =>
    r.request().method() === "GET"
      ? r.fulfill({ json: { review_policy: "ci", items: [feature] } })
      : r.fallback(),
  );
  await page.route(
    "**/ui-api/projects/shop/features/feature_landing/reviews",
    (r) => {
      ciReads++;
      expect(r.request().method()).toBe("GET");
      return r.fulfill({
        json: {
          revision: feature.revision,
          items: [
            {
              name: "web",
              link,
              match: "no_candidate",
              review: {
                provider: "gitlab",
                number: 73,
                title: request,
                url: "https://gitlab.example/team/site/-/merge_requests/73",
                state: "open",
                draft: false,
                source: { name: "landing", commit: "a".repeat(40) },
                target: { name: "main", commit: "b".repeat(40) },
                ci: "failed",
                checks: [],
              },
            },
          ],
        },
      });
    },
  );
  await page.route(scope + "repository", (r) => {
    const { review } = r.request().postDataJSON();
    if (review.action === "approval-preview") return r.fallback();
    actions.push(review);
    item.approval = { attempt, version, reviewer: "maya", at: now };
    return r.fulfill({ json: {} });
  });
  await page.reload();
  await desk.getByRole("button", { name: "Full diff" }).click();
  const progress = desk.getByRole("progressbar", { name: "Files viewed" });
  await expect(progress).toHaveAttribute("max", "100");
  await expect(progress).toHaveAttribute("value", "0");
  await page
    .getByRole("button", { name: "Task details for ticket #1" })
    .click();
  await expect(page.getByRole("region", { name: "CI checks" })).toContainText(
    "Failed",
  );
  await page.keyboard.press("Escape");
  await desk.getByRole("button", { name: "Finish review" }).click();
  const finish = page.getByRole("dialog", { name: "Finish review" });
  await expect(finish).toContainText("Approval covers all 100 files");
  await expect(finish).not.toContainText(
    /Prepare test|Test plan|Record pass|passing CI/i,
  );
  const terminal = finish.getByRole("link", { name: /Open terminal/ });
  await expect(terminal).toHaveAttribute(
    "href",
    /workspaces\/ws_agent\?checkout=work_landing/,
  );
  const approve = finish.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toBeEnabled();
  await capture("local-review");
  await page.setViewportSize({ width: 360, height: 740 });
  await expect(approve).toBeInViewport();
  await capture("local-review-phone");
  expect(actions).toEqual([]);
  await approve.click();
  await expect(
    desk.getByRole("button", { name: "Integrate", exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(progress).toHaveAttribute("value", "0");
  expect(actions).toEqual([{ action: "approve", attempt, version }]);
  expect(ciReads).toBe(1);
  expect(writes).toEqual([]);
});

test("suggested mode shows one file at a time and sends only selected excerpts to a separate review", async ({
  page,
}) => {
  const { file, desk, writes, capture } = await reviewWithComments(page);
  const calls: { path: string; body: Record<string, string> }[] = [];
  await page.route(/\/ui-api\/work-items(?:\/work_advice\/run)?$/, (r) => {
    if (r.request().method() !== "POST") return r.fallback();
    calls.push({
      path: new URL(r.request().url()).pathname,
      body: r.request().postDataJSON(),
    });
    return r.fulfill({
      json: {
        id: "work_advice",
        project_id: "shop",
        kind: "research",
        workspace_id: "ws_agent",
      },
    });
  });
  await page.route("**/work-items/work_advice/attempts?*", (r) =>
    r.fulfill({
      json: {
        items: [
          {
            id: "advice_1",
            work_item_id: "work_advice",
            workspace_id: "ws_agent",
            task_id: "review_result",
            state: "completed",
            created_at: now,
          },
        ],
      },
    }),
  );
  const adviceText = "Check whether the mute setting survives a scene change.";
  await page.route("**/tasks/review_result/result?*", (r) =>
    r.fulfill({
      json: { content: adviceText, next_offset: -1 },
    }),
  );
  const view = desk
    .getByRole("complementary", { name: "Changed files" })
    .getByRole("group", { name: "File view" });
  const all = view.getByRole("button", { name: "All files" });
  const suggested = view.getByRole("button", { name: "Suggested" });
  await expect(
    desk.getByRole("button", { name: /^(Focus|Show all files)$/ }),
  ).toHaveCount(0);
  await expect(all).toHaveAttribute("aria-pressed", "true");
  await suggested.press("Enter");
  const changes = desk.getByRole("region", { name: "Changes", exact: true });
  await expect(changes.getByRole("article")).toHaveCount(1);
  await expect(file).toBeVisible();
  const list = desk.getByRole("region", { name: "Suggested files" });
  await expect(list).toContainText("Check access rules");
  await expect(
    desk.getByRole("group", { name: "Suggested file navigation" }),
  ).toHaveCount(0);
  await list.getByRole("button", { name: /app\.js/ }).press("Enter");
  await suggested.click();
  await expect(changes.getByRole("article", { name: "app.js" })).toBeVisible();
  await expect(
    desk.getByRole("heading", { name: "0 of 3 suggested files viewed" }),
  ).toBeVisible();
  await capture("focus");
  const count = desk.getByRole("button", { name: "Open 1 thread on app.js" });
  await count.click();
  const draft = desk.getByLabel("Review comment", { exact: true });
  await draft.fill("Check the volume slider in Preview");
  await desk.getByRole("button", { name: "Close discussion" }).click();
  await page.setViewportSize({ width: 360, height: 780 });
  await expect(
    desk.getByRole("heading", { name: "0 of 3 viewed" }),
  ).toBeVisible();
  await capture("focus-phone");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(360);
  const ask = desk.getByRole("button", { name: "Ask an agent" });
  await ask.press("Enter");
  const dialog = page.getByRole("dialog", {
    name: /Ask an agent|Agent review/,
  });
  const start = dialog.getByRole("button", { name: "Start agent review" });
  await expect(start).toBeDisabled();
  await expect(
    dialog.getByRole("checkbox", { name: /night\.webp/ }),
  ).toHaveCount(0);
  await dialog.getByRole("checkbox", { name: "Include app.js" }).check();
  await dialog.getByLabel("Question for the agent").fill("Can I mute a scene?");
  await dialog.getByText("Preview what the agent will receive").click();
  const prompt = await dialog.locator("pre").innerText();
  expect(prompt).toContain("const sound = true;");
  expect(prompt).toContain("Can I mute a scene?");
  expect(prompt).toContain("security concerns");
  expect(prompt).not.toMatch(
    /otherFile|Check the mute button|Build a landing page/,
  );
  expect(calls).toEqual([]);
  await capture("agent-phone");
  await start.click();
  await expect(
    dialog.getByRole("link", { name: "Open agent review conversation" }),
  ).toBeVisible();
  expect(calls.map((c) => c.path)).toEqual([
    "/ui-api/work-items",
    "/ui-api/work-items/work_advice/run",
  ]);
  expect(calls[0].body).toMatchObject({
    kind: "research",
    instruction: prompt,
    project_id: "shop",
  });
  await page.keyboard.press("Escape");
  const advice = desk.getByRole("button", {
    name: "Agent review",
    exact: true,
  });
  await expect(advice).toBeVisible();
  await expect(desk.getByRole("button", { name: "Test app" })).toHaveCount(0);
  await page.getByRole("button", { name: "Agent view: Review" }).press("Enter");
  await page.getByRole("menuitemradio", { name: "Preview" }).click();
  await expect(page).toHaveURL(/view=workspace/);
  await expect(
    page.getByRole("button", { name: "Agent view: Preview" }),
  ).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await expect(suggested).toHaveAttribute("aria-pressed", "true");
  await expect(changes.getByRole("article", { name: "app.js" })).toBeVisible();
  await advice.click();
  await expect(
    dialog.getByRole("link", { name: "Open agent review conversation" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await count.click();
  await expect(draft).toHaveValue("Check the volume slider in Preview");
  await all.click();
  await expect(changes.getByRole("article")).toHaveCount(7);
  await expect(draft).toBeVisible();
  await suggested.click();
  await expect(changes.getByRole("article", { name: "app.js" })).toBeVisible();
  await expect(draft).toHaveValue("Check the volume slider in Preview");
  await desk.getByRole("button", { name: "AI review" }).click();
  const overview = desk.getByRole("region", { name: "AI review" });
  await expect(overview).toContainText(adviceText);
  await capture("overview-advice");
  await desk.getByRole("button", { name: "Full diff" }).click();
  await expect(changes.getByRole("article")).toHaveCount(7);
  expect(calls).toHaveLength(2);
  expect(writes).toEqual([]);
});

async function openEditor(page: Page, overrides: Partial<WorkItem> = {}) {
  const { threads } = await openDirectory(page, [{ ...landing, ...overrides }]);
  const files = new Map([
    [
      "app.js",
      "const scenes = ['Lake', 'Night'];\r\nconst showScene = (name) => {\r\n  document.title = name;\r\n};\r\n",
    ],
    ["index.html", "<main>Stillwild</main>"],
    ["style.css", "body { color: #111; }"],
    ["assets/fonts/Sans.ttf", "\0binary"],
    ["assets/scenes/night.webp", "\0night"],
  ]);
  const writes: Record<string, string>[] = [];
  await page.route("**/ui-api/work-items/work_landing/files?*", (r) => {
    if (r.request().method() === "GET")
      return r.fulfill({ json: { paths: [...files.keys()] } });
    const path = r.request().postDataJSON().path;
    const content = files.get(path);
    if (content === undefined)
      return r.fulfill({ status: 404, json: { code: "NOT_FOUND" } });
    return r.fulfill({
      json: { path, content: Buffer.from(content).toString("base64") },
    });
  });
  await page.route(
    "**/ui-api/projects/shop/checkouts/work_landing/repository",
    async (r) => {
      const review = r.request().postDataJSON().review;
      const { action, path, message, version } = review;
      if (action === "approval-preview")
        return r.fulfill({
          json: { review: { files: [], version: "f".repeat(64) } },
        });
      writes.push(review);
      const existing = files.get(path);
      const { createHash } = await import("node:crypto");
      if (
        action === "create"
          ? existing !== undefined
          : existing === undefined ||
            version !== createHash("sha256").update(existing).digest("hex")
      )
        return r.fulfill({
          status: 409,
          json: { code: "WORKTREE_REVIEW_CHANGED" },
        });
      if (action === "delete") files.delete(path);
      else files.set(path, message);
      return r.fulfill({
        json: {
          review: {
            action,
            path,
            version: createHash("sha256")
              .update(message ?? existing)
              .digest("hex"),
          },
        },
      });
    },
  );
  await threads.getByRole("link", { name: /^Editor for Build/ }).click();
  const editor = page.getByRole("region", { name: "Task editor" });
  const code = editor.getByRole("textbox", { name: "File contents" });
  const button = (name: string) =>
    editor.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const capture = async (name: string) => {
    if (process.env.REVIEW_SCREENSHOTS)
      await page.screenshot({
        path: test.info().outputPath(name + ".png"),
        animations: "disabled",
      });
  };
  await expect(button("app.js")).toBeVisible();
  return { code, button, editor, files, writes, dialog, capture };
}

test("workspace editor edits, creates and deletes files on the current task", async ({
  page,
}) => {
  const { code, button, files, writes, dialog, capture } =
    await openEditor(page);
  await expect(code).toContainText("const scenes");
  await expect(button("Save")).toBeDisabled();
  await code.press("Control+Home");
  await page.keyboard.insertText("// Updated by Maya");
  await page.keyboard.press("Enter");
  await expect(button("Save")).toBeEnabled();
  await capture("editor");
  await code.press("Control+s");
  await expect(page.getByText("Saved to task")).toBeVisible();
  await expect(code).toBeFocused();
  expect(files.get("app.js")).toMatch(/^\/\/ Updated by Maya\r\nconst scenes/);
  expect(writes[0]).toMatchObject({
    action: "edit",
    attempt: landing.latest_attempt_id,
    path: "app.js",
  });
  await button("New file").press("Enter");
  const field = dialog.getByLabel("File path");
  await field.fill("../app.js");
  await expect(
    dialog.getByRole("button", { name: "Open in editor" }),
  ).toBeDisabled();
  await field.fill("app.js");
  await expect(dialog.getByRole("alert")).toContainText("already");
  await field.fill("src/hello.ts");
  await field.press("Enter");
  await expect(code).toHaveText("");
  await expect(code).toBeFocused();
  await page.keyboard.insertText("export const greeting = 'Hello';");
  await button("Save").click();
  await expect(page.getByText("Saved to task")).toBeVisible();
  await expect(button("hello.ts")).toHaveAttribute("aria-current", "page");
  expect(writes[1]).toEqual({
    action: "create",
    path: "src/hello.ts",
    attempt: landing.latest_attempt_id,
    message: "export const greeting = 'Hello';",
  });
  await button("Delete file").press("Enter");
  await expect(dialog).toContainText("src/hello.ts");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(files.has("src/hello.ts")).toBeTruthy();
  await button("Delete file").click();
  await dialog.getByRole("button", { name: "Delete file" }).click();
  await expect(button("hello.ts")).toHaveCount(0);
  await expect(page.getByText("Deleted src/hello.ts")).toBeVisible();
  expect(writes[2]).toMatchObject({
    action: "delete",
    path: "src/hello.ts",
    attempt: landing.latest_attempt_id,
  });
  expect(files.has("src/hello.ts")).toBeFalsy();
  await button("Run files").click();
  await page.getByRole("button", { name: "Back to editor" }).click();
  await expect(code).toContainText("Updated by Maya");
});

test("workspace editor protects drafts on navigation and stale saves", async ({
  page,
}) => {
  const { code, button, files, dialog, editor, writes } =
    await openEditor(page);
  await code.press("Control+End");
  await page.keyboard.insertText("// my draft");
  await page
    .getByRole("button", { name: "Task settings", exact: true })
    .click();
  await expect(
    page.getByLabel("Workspace profile", { exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(code).toContainText("my draft");
  await button("index.html").click();
  await dialog.getByRole("button", { name: "Stay in editor" }).click();
  await expect(code).toContainText("my draft");
  files.set("app.js", "// newer content");
  await button("Save").click();
  await expect(editor.getByRole("alert")).toContainText("file or task changed");
  await expect(code).toContainText("my draft");
  await expect(button("Save")).toBeDisabled();
  await page
    .getByRole("group", { name: "Agent view" })
    .getByRole("button", { name: "Chat" })
    .click();
  await dialog.getByRole("button", { name: "Stay in editor" }).click();
  await expect(page).toHaveURL(/view=files/);
  await button("Refresh files").click();
  await dialog.getByRole("button", { name: "Discard changes" }).click();
  await expect(code).toContainText("newer content");
  expect(writes).toHaveLength(1);
});

test("workspace editor opens files on a narrow phone and confirms deleting a binary", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const { code, button, dialog, files, capture, editor } =
    await openEditor(page);
  await capture("editor-tree-phone");
  await button("index.html").click();
  await expect(code).toContainText("Stillwild");
  await code.press("Control+End");
  await page.keyboard.insertText("Hello");
  await capture("editor-phone");
  expect(await editor.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(
    360,
  );
  await button("Back to file list").press("Enter");
  await button("index.html").press("Enter");
  await expect(code).toContainText("Hello");
  await button("Save").click();
  await expect(editor).toContainText("Saved to task");
  await button("Back to file list").click();
  await button("assets").click();
  await button("fonts").click();
  await button("Sans.ttf").click();
  await expect(code).toHaveCount(0);
  await button("Delete file").click();
  await dialog.getByRole("button", { name: "Delete file" }).click();
  await expect(button("app.js")).toBeVisible();
  expect(files.has("assets/fonts/Sans.ttf")).toBeFalsy();
});

test("workspace editor stays read only during a run", async ({ page }) => {
  const { code, button, writes, editor } = await openEditor(page, {
    state: "running",
  });
  await expect(editor).toContainText("Agent running");
  await expect(code).toHaveAttribute("aria-readonly", "true");
  await expect(button("New file")).toHaveCount(0);
  await expect(button("Delete file")).toHaveCount(0);
  await expect(button("Save")).toHaveCount(0);
  expect(writes).toHaveLength(0);
});

test("workspace editor creates an empty file and discards only after confirmation", async ({
  page,
}) => {
  const { code, button, files, writes, dialog, capture } =
    await openEditor(page);
  await page.getByRole("button", { name: "Switch to light theme" }).click();
  await button("New file").click();
  const field = dialog.getByLabel("File path");
  await field.fill(".env");
  await expect(dialog.getByRole("alert")).toContainText("reserved");
  await field.fill("src/empty.txt");
  await field.press("Enter");
  await button("Save").click();
  await expect(page.getByText("Saved to task")).toBeVisible();
  expect(files.get("src/empty.txt")).toBe("");
  await button("app.js").click();
  await expect(code).toContainText("const scenes");
  await capture("editor-light");
  await code.press("Control+End");
  await page.keyboard.insertText("discard me");
  await page
    .getByRole("group", { name: "Agent view" })
    .getByRole("button", { name: "Chat" })
    .click();
  await dialog.getByRole("button", { name: "Discard changes" }).click();
  await expect(page).toHaveURL(/view=conversation/);
  expect(writes).toHaveLength(1);
});

test("the ticket drawer shows the board description, linked CI and current target without leaving the thread", async ({
  page,
}) => {
  const link = { connection_id: "code", number: 12 };
  let calls = 0;
  const { threads } = await openDirectory(
    page,
    [{ ...landing, archived: false }],
    [],
    {
      card: {
        priority: "high",
        owner: "Maya Shah",
        description:
          "Let visitors **switch scenes** without losing their audio settings.\n\n- [x] Keep volume between scenes\n- [ ] Check keyboard controls",
        source: {
          connection_id: "code",
          number: 61,
          repository: "team/site",
          title: request,
          url: "https://github.com/team/site/issues/61",
          synced_at: now,
          state: "open",
        },
      },
      feature: {
        reviews: { web: link },
        services: ["web"],
        title: "Ambient player",
        stage: "testing",
      },
    },
  );
  await page.route(
    "**/ui-api/projects/shop/features/feature_landing/reviews",
    (r) => {
      calls++;
      const first = calls === 1;
      const commit = "a".repeat(40);
      return r.fulfill({
        json: {
          revision: 1,
          items: [
            {
              name: "web",
              link,
              match: first ? "source_changed" : "matched",
              review: {
                provider: "github",
                number: 12,
                url: "https://github.com/team/site/pull/12",
                title: request,
                state: "open",
                draft: false,
                source: { name: "feature/audio", commit },
                target: { name: "release/2", commit: "b".repeat(40) },
                ci: first ? "failed" : "passed",
                checks: [
                  {
                    name: "Browser tests",
                    state: first ? "failed" : "passed",
                    commit,
                    url: "https://github.com/team/site/runs/23",
                  },
                ],
              },
            },
          ],
        },
      });
    },
  );
  await threads.getByRole("link", { name: /^Chat with Build/ }).click();
  const trigger = page.getByRole("button", {
    name: "Task details for ticket #1",
  });
  await expect(trigger).toBeVisible();
  expect(calls).toBe(0);
  await trigger.press("Enter");
  const sheet = page.getByRole("dialog", { name: request });
  const ticket = sheet.getByRole("region", { name: "Ticket details" });
  await expect(ticket.locator("strong")).toHaveText("switch scenes");
  await expect(ticket.getByText("Maya Shah")).toBeVisible();
  await expect(ticket).toContainText("High");
  await expect(
    ticket.getByRole("link", { name: "team/site #61" }),
  ).toHaveAttribute("href", "https://github.com/team/site/issues/61");
  const checks = sheet.getByRole("region", { name: "CI checks" });
  await expect(
    checks.getByRole("link", { name: "GitHub PR #12" }),
  ).toHaveAttribute("href", "https://github.com/team/site/pull/12");
  await expect(checks).toContainText("feature/audio");
  await expect(checks).toContainText("release/2");
  await expect(checks).toContainText("Failed");
  await expect(checks).toContainText("Source changed");
  await expect(
    checks.getByRole("link", { name: "Browser tests" }),
  ).toHaveAttribute("href", "https://github.com/team/site/runs/23");
  await expect(sheet).not.toContainText(/Latest handoff|Other changes/);
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    if (process.env.REVIEW_SCREENSHOTS)
      await page.screenshot({
        path: test.info().outputPath("ticket-ci-" + width + ".png"),
        animations: "disabled",
      });
    expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
  }
  await checks
    .getByRole("button", { name: "Refresh CI checks" })
    .press("Enter");
  await expect(checks).toContainText("Passed");
  await expect(checks.getByRole("link", { name: "Browser tests" })).toHaveCount(
    0,
  );
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(page).toHaveURL(/view=conversation/);
  expect(calls).toBe(2);
});

test("the Security card lists skipped checks even without a file diff", async ({
  page,
}) => {
  const { threads } = await openDirectory(page, [landing]);
  const version = "a".repeat(64);
  const scope = "**/ui-api/projects/shop/checkouts/work_landing/";
  const skipped = [
    "Dependency database unavailable",
    "Skipped vendor/package.lock",
  ];
  await page.route(scope + "repository", (r) =>
    r.fulfill({ json: { review: { version, files: [] } } }),
  );
  await page.route(scope + "security", (r) =>
    r.fulfill({ json: { version, status: "partial", skipped } }),
  );
  await threads.getByRole("link", { name: /^Review Build/ }).click();
  const card = page.getByRole("region", { name: "Security", exact: true });
  await expect(card).toContainText("Scan incomplete");
  await expect(card).toContainText("Counts are provisional");
  await expect(card.getByRole("button", { name: "Rescan" })).toBeEnabled();
  await expect(card.getByRole("button", { name: "View report" })).toHaveCount(
    0,
  );
  await card.getByText("Skipped checks or inputs (2)").press("Enter");
  for (const message of skipped)
    await expect(card.getByText(message)).toBeVisible();
});

test("Trivy warnings stay advisory and selected findings produce editable revision-bound drafts", async ({
  page,
}) => {
  const { desk, writes, scope, version, item, capture } =
    await reviewWithComments(page);
  const path = "app.js";
  const files = [{ path, fingerprint: "a".repeat(64), status: "M" }];
  const findings = [
    {
      repo: "",
      id: "advisory",
      name: "sample-router",
      rule: "DEMO-123",
      version: "1.2.3",
      fix: "1.2.4",
      type: "Dependency",
      severity: "Critical",
      change: "New",
      path,
    },
    {
      repo: "",
      id: "secret",
      name: "never-display-this-match",
      rule: "example-secret",
      fix: "never-display-this-match",
      type: "Secret",
      severity: "High",
      change: "New",
      line: 1,
      path,
    },
    {
      repo: "",
      id: "prior",
      name: "prior",
      rule: "DEMO-111",
      type: "Dependency",
      severity: "Low",
      change: "Existing",
      path: "other.lock",
    },
  ];
  await page.route(scope + "repository", (r) =>
    r.fulfill({
      json: {
        review: {
          version,
          files,
          uncommitted: true,
          patch: r.request().postDataJSON().review.path
            ? "--- a/app.js\n+++ b/app.js\n@@ -1 +1 @@\n-before\n+after\n"
            : undefined,
        },
      },
    }),
  );
  let scans = 0;
  await page.route(scope + "security", (r) => {
    const body = r.request().postDataJSON();
    expect(body).toMatchObject({ version, attempt: item.latest_attempt_id });
    if (body.refresh) scans++;
    return r.fulfill({
      json: { version, findings, status: "complete", scanner: "Trivy" },
    });
  });
  await page.reload();
  const overview = desk.getByRole("region", { name: "AI review" });
  await expect(overview).toContainText("2 new · 1 existing");
  await expect(overview).toContainText("Suspected secret");
  await expect(overview).not.toContainText("never-display-this-match");
  await capture("overview-security");
  await overview.getByRole("button", { name: "app.js:1" }).press("Enter");
  await expect(
    desk.getByRole("table", { name: "Findings in this file" }),
  ).toBeVisible();
  await desk.getByRole("button", { name: "AI review" }).click();
  const security = overview.getByRole("region", { name: "Security" });
  const table = security.getByRole("table", { name: "Security findings" });
  const toggle = security.getByRole("button", { name: /^(View|Hide) report$/ });
  await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(table.getByRole("row")).toHaveCount(4);
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await table.scrollIntoViewIfNeeded();
    expect(
      await overview.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await capture("security-report-" + width);
  }
  await toggle.press("Space");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(table).toBeHidden();
  const warning = desk.getByRole("button", { name: /Trivy found/ });
  await expect(warning).toContainText(
    "1 new suspected secret and 1 new Critical finding",
  );
  await warning.press("Enter");
  await expect(table.getByRole("row")).toHaveCount(3);
  const heading = security.locator("summary").first();
  await expect(heading).toBeFocused();
  await heading.press("Space");
  await expect(table).toBeHidden();
  await desk.getByRole("button", { name: "Finish review" }).click();
  const finish = page.getByRole("dialog", { name: "Finish review" });
  await expect(
    finish.getByRole("button", { name: "Approve", exact: true }),
  ).toBeEnabled();
  await finish.getByRole("button", { name: /Trivy found/ }).click();
  await expect(table.getByRole("row")).toHaveCount(3);
  await expect(table).toBeInViewport();
  await expect(desk).not.toContainText("never-display-this-match");
  await capture("security-warning");
  await table.getByLabel("Select page").check();
  await security.getByRole("button", { name: "Request changes" }).click();
  const change = page.getByRole("dialog", { name: "Request changes" });
  const feedback = change.getByRole("textbox");
  await expect(feedback).toHaveValue(/sample-router.*1\.2\.4.*DEMO-123/);
  await expect(feedback).toHaveValue(/example-secret.*app.js/);
  await expect(feedback).not.toHaveValue(/never-display/);
  let submitted: unknown;
  await page.route("**/ui-api/work-items/work_landing/review", (r) => {
    submitted = r.request().postDataJSON();
    return r.fulfill({
      status: 409,
      json: { code: "WORKTREE_REVIEW_CHANGED" },
    });
  });
  await feedback.fill("Recheck the package version.");
  await change.getByRole("button", { name: "Send change request" }).click();
  await expect(change).toContainText("Refresh the review");
  await expect(feedback).toHaveValue("Recheck the package version.");
  expect(submitted).toMatchObject({
    expected_version: version,
    expected_attempt_id: item.latest_attempt_id,
    accepted: false,
    feedback: "Recheck the package version.",
  });
  await page.keyboard.press("Escape");
  await security.getByRole("button", { name: "Create task" }).click();
  const task = page.getByRole("dialog", { name: "Create task" });
  await expect(task.getByLabel("Description")).toHaveValue(/DEMO-123/);
  await expect(task.getByLabel("Description")).toHaveValue(/example-secret/);
  await task.getByRole("button", { name: "Cancel" }).click();
  await security.getByRole("button", { name: "Rescan" }).click();
  await expect.poll(() => scans).toBe(1);
  await table.getByRole("button", { name: /Open app.js.*DEMO-123/ }).click();
  await expect(
    desk.getByRole("table", { name: "Findings in this file" }),
  ).toBeVisible();
  await desk.getByRole("button", { name: "Back to Security" }).click();
  await expect(table.getByRole("row")).toHaveCount(3);
  await expect(
    table.getByRole("button", { name: "Details for sample-router" }),
  ).toBeFocused();
  await table
    .getByRole("button", { name: "Details for sample-router" })
    .click();
  await table.getByRole("button", { name: "Discuss" }).click();
  await page.getByRole("menuitem", { name: "Accepted risk" }).click();
  const note = desk.getByLabel("Review comment", { exact: true });
  await expect(note).toHaveValue(/Accepted risk/);
  await expect(desk.getByLabel("Block integration")).not.toBeChecked();
  await desk.getByRole("button", { name: "Close discussion" }).click();
  await expect(table.getByRole("row")).toHaveCount(3);
  await table.getByLabel("Select page").check();
  await security.getByRole("button", { name: "Draft instructions" }).click();
  const draft = page.getByPlaceholder("Tell the agent what to do next…");
  await expect(draft).toHaveValue(/DEMO-123/);
  await expect(page.getByText(/supersedes this review/)).toHaveCount(0);
  await expect(draft).not.toHaveValue(/never-display/);
  await expect(
    page.getByRole("button", { name: "Check findings" }),
  ).toBeVisible();
  expect(writes).toEqual([]);
});

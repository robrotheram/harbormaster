import { mockSession } from "./session";
import { test, expect, type Page } from "@playwright/test";
import { checkRegion } from "./accessibility";
function overviewCards() {
  return [
    {
      id: "work_search",
      number: 2,
      title: "Add task search and filters",
      priority: "normal",
      dependencies: ["work_welcome"],
    },
    {
      id: "work_keyboard",
      number: 3,
      title: "Check keyboard navigation",
      priority: "low",
      dependencies: ["work_search"],
    },
    {
      id: "work_welcome",
      number: 1,
      title: "Build a welcome page",
      priority: "high",
      dependencies: [],
    },
  ].map((c) => ({
    ...c,
    project_id: "A",
    revision: 1,
    stage: "planned",
    owner: "",
    owner_id: "",
    description:
      "Create a useful, accessible task dashboard.\n\n### Acceptance criteria\n- Clear empty and loading states\n- Works on a phone and laptop",
    work: {
      id: c.id,
      project_id: "A",
      workspace_id: "",
      specification_path: "",
      specification_digest: "",
      kind: "software",
      state: "planned",
      created_at: "2026-11-17T10:00:00Z",
      updated_at: "2026-11-17T10:00:00Z",
    },
  }));
}

async function overview(
  page: Page,
  canStart = true,
  userId = "alice",
  cards = overviewCards(),
  otherMembers: string[] = [],
) {
  const requests: string[] = [];
  const edits: Record<string, unknown>[] = [];
  let failEdit = true;
  let starts = 0;
  await mockSession(page, {
    id: userId,
    email: `${userId}@example.com`,
    name: userId,
  });
  await page.route("**/ui-api/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    requests.push(path);
    if (path === "/ui-api/projects")
      return r.fulfill({
        json: { items: [{ id: "A", name: "Sample project" }] },
      });
    if (path.endsWith("/capabilities"))
      return r.fulfill({
        json: {
          can_import: false,
          can_start: canStart,
          start_reason:
            "Starting agents requires a project-isolated worker. Ask a platform operator to configure project isolation.",
        },
      });
    if (path.endsWith("/members"))
      return r.fulfill({
        json: {
          can_manage: true,
          user_id: userId,
          items: [
            {
              user_id: "alice",
              email: "alice@example.com",
              role: "admin",
              status: "active",
            },
            {
              user_id: "bob",
              email: "bob@example.com",
              role: "member",
              status: "active",
            },
            ...otherMembers.map((id) => ({
              user_id: id,
              email: `${id}@example.com`,
              role: "member",
              status: "active",
            })),
            {
              user_id: "pending",
              email: "pending@example.com",
              role: "member",
              status: "invited",
            },
          ],
        },
      });
    if (path === "/ui-api/workspaces")
      return r.fulfill({
        json: {
          items: [
            {
              id: "ws_existing",
              name: "Existing worker",
              project_id: "A",
              ready: true,
            },
          ],
        },
      });
    if (path === "/ui-api/board") return r.fulfill({ json: { items: cards } });
    if (path === "/ui-api/work-items")
      return r.fulfill({ json: { items: cards.map((c) => c.work) } });
    if (path.startsWith("/ui-api/board/") && r.request().method() === "POST") {
      const id = path.split("/")[3],
        card = cards.find((c) => c.id === id)!;
      if (path.endsWith("/start")) {
        expect(r.request().postDataJSON().workspace_id).toBe("");
        starts++;
        return r.fulfill({
          status: 202,
          json: { id: "attempt_one", work_item_id: id },
        });
      }
      const body = r.request().postDataJSON();
      edits.push(body);
      if (body.title && failEdit) {
        failEdit = false;
        return r.fulfill({
          status: 503,
          json: { code: "STORAGE_UNAVAILABLE" },
        });
      }
      expect(body.revision).toBe(card.revision);
      Object.assign(card, body, { revision: card.revision + 1 });
      if (body.owner_id !== undefined)
        card.owner = body.owner_id ? `${body.owner_id}@example.com` : "";
      return r.fulfill({ json: card });
    }
    if (path.startsWith("/ui-api/work-items/")) {
      const card = cards.find((c) => c.id === path.split("/")[3]);
      if (card && !path.endsWith("/attempts") && !path.endsWith("/instruction"))
        return r.fulfill({ json: card.work });
    }
    return r.fulfill({ json: { items: [] } });
  });
  return { cards, requests, edits, starts: () => starts };
}

test("Overview edits, assigns, links dependencies and launches the same task", async ({
  page,
}) => {
  const fixture = await overview(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/app/projects/A/team");
  const rows = page.locator(".team-table tbody tr");
  await expect(rows.first()).toContainText("Build a welcome page");
  await expect(rows.first().locator(".priority-high")).toHaveText("↑High");
  await expect(page.locator(".team-table")).not.toContainText("work_");
  await expect(
    rows.first().getByRole("button", { name: "Start work", exact: true }),
  ).toBeEnabled();
  await page
    .getByRole("button", { name: "Add task search and filters", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Add task search and filters" }),
  ).toBeVisible();
  const title = dialog.getByRole("heading", {
    name: "Add task search and filters",
  });
  const inline = await title.evaluate((heading) => {
    const titleBounds = heading.getBoundingClientRect();
    const actions = heading.nextElementSibling!.getBoundingClientRect();
    return (
      actions.left >= titleBounds.right &&
      Math.abs(
        (actions.top + actions.bottom - titleBounds.top - titleBounds.bottom) /
          2,
      ) < 2
    );
  });
  expect(inline).toBe(true);
  await dialog
    .getByRole("button", { name: "Assign to me", exact: true })
    .click();
  await expect(
    dialog.getByRole("combobox", { name: "Assignee", exact: true }),
  ).toHaveText("alice@example.com");
  await dialog.getByRole("combobox", { name: "Assignee", exact: true }).click();
  await page.getByLabel("Search assignee", { exact: true }).fill("bob");
  await expect(page.getByRole("option", { name: /pending/ })).toHaveCount(0);
  await page.getByRole("option", { name: /bob@example.com/ }).click();
  await expect(
    dialog.getByRole("combobox", { name: "Assignee", exact: true }),
  ).toHaveText("bob@example.com");
  const edit = dialog.getByRole("button", { name: "Edit", exact: true });
  await edit.focus();
  await expect(page.getByRole("tooltip")).toHaveText("Edit task");
  await edit.press("Enter");
  await expect(dialog.getByLabel("Task title", { exact: true })).toBeVisible();
  await expect(
    dialog.getByLabel("Task description", { exact: true }),
  ).toBeVisible();
  await dialog
    .getByLabel("Task title", { exact: true })
    .fill("Search tasks by owner");
  await dialog
    .getByLabel("Task description", { exact: true })
    .fill("Both fields save together.");
  await dialog
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.getByLabel("Task title", { exact: true })).toHaveValue(
    "Search tasks by owner",
  );
  await dialog
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await expect(
    dialog.getByRole("heading", { name: "Search tasks by owner" }),
  ).toBeVisible();
  await expect(
    dialog.getByText("Both fields save together.", { exact: true }),
  ).toBeVisible();
  expect(fixture.edits.at(-1)).toMatchObject({
    title: "Search tasks by owner",
    description: "Both fields save together.",
  });
  await dialog.getByLabel("Priority", { exact: true }).selectOption("high");
  await expect(dialog.getByLabel("Priority", { exact: true })).toHaveValue(
    "high",
  );
  await dialog
    .getByRole("link", { name: "#1 Build a welcome page", exact: true })
    .click();
  await expect(
    dialog.getByRole("heading", { name: "Build a welcome page" }),
  ).toBeVisible();
  await expect(page).toHaveURL(/work=work_welcome/);
  await dialog
    .getByRole("combobox", { name: "Add dependency", exact: true })
    .click();
  await page.getByLabel("Search add dependency", { exact: true }).fill("#3");
  await page
    .getByRole("option", { name: "#3 Check keyboard navigation", exact: true })
    .click();
  await expect(
    dialog.getByRole("link", {
      name: "#3 Check keyboard navigation",
      exact: true,
    }),
  ).toBeVisible();
  const rule = dialog.getByRole("combobox", { name: "Dependency rule for #3" });
  const start = dialog.getByRole("button", { name: "Start work" });
  await rule.selectOption("decision");
  await expect(start).toBeDisabled();
  await rule.selectOption("integrated");
  await expect(start).toBeEnabled();
  await dialog
    .getByRole("button", { name: "Remove dependency #3", exact: true })
    .click();
  await expect(
    dialog.getByRole("link", {
      name: "#3 Check keyboard navigation",
      exact: true,
    }),
  ).toHaveCount(0);
  await checkRegion(page, '[role="dialog"]');
  await dialog.getByRole("button", { name: "Start work", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Start work" })
    .getByRole("button", { name: "Start work", exact: true })
    .click();
  await expect(page).toHaveURL(/\/work\?work=work_welcome/);
  expect(fixture.starts()).toBe(1);
});

test("Import explains access without forbidden requests, and the task pane reflows on mobile", async ({
  page,
}) => {
  const fixture = await overview(page, false);
  await page.goto("/app/projects/A/team");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(
    page.getByText(/Ask a platform operator to import GitHub or GitLab issues/),
  ).toBeVisible();
  expect(fixture.requests.some((p) => p.includes("forge-connections"))).toBe(
    false,
  );
  await expect(page.getByRole("alert")).toHaveCount(0);
  const panel = page.getByRole("region", { name: "Import repository issues" });
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(panel).toHaveCount(0);
  await page
    .getByRole("button", { name: "Build a welcome page", exact: true })
    .click();
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("button", { name: "Start work", exact: true }),
  ).toBeDisabled();
  await expect(
    dialog.getByText(/Starting agents requires a project-isolated worker/),
  ).toBeVisible();
  expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(
    true,
  );
  await dialog.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(dialog.getByLabel("Task title", { exact: true })).toBeVisible();
  expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(
    true,
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("Overview and task details remain readable in light mode", async ({
  page,
}) => {
  await overview(page);
  await page.goto("/app/projects/A/team");
  await page
    .getByRole("button", { name: "Switch to light theme", exact: true })
    .click();
  await expect(page.locator(".team-table tbody tr")).toHaveCount(3);
  await checkRegion(page, ".overview-page");
  await page
    .getByRole("button", { name: "Build a welcome page", exact: true })
    .click();
  await checkRegion(page, '[role="dialog"]');
});

test("all open tasks stay discoverable and actions fit at desktop and phone sizes", async ({
  page,
}) => {
  const fixture = await overview(page);
  Object.assign(fixture.cards[2], {
    owner: "alice@example.com",
    owner_id: "alice",
  });
  Object.assign(fixture.cards[0], { owner: "alice@example.com", owner_id: "" });
  const longOwner = "developer-a@demo-api.integration.example.com";
  fixture.cards[1].owner = longOwner;
  fixture.cards[0].work.state = "in_progress";
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/app/projects/A/team");
  const rows = page.locator(".team-table tbody tr");
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toContainText("Build a welcome page");
  await expect(rows.first().locator(".task-assignee")).toContainText("You");
  await expect(page.locator(".team-table")).toContainText("Ready to start");
  await expect(
    page.getByLabel("Filter by owner").locator("option"),
  ).toHaveCount(4);
  for (const width of [1440, 1280, 1024, 320, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const name of ["Activity", "Archive", "Import"]) {
      const icon = page
        .getByRole("button", { name, exact: true })
        .locator("svg");
      await expect(icon).toBeVisible();
      await expect(icon).toBeInViewport();
    }
    for (const row of await rows.all()) {
      const button = row.getByRole("button", {
        name: "Start work",
        exact: true,
      });
      await expect(button).toHaveCSS("height", width >= 1280 ? "32px" : "36px");
      const start = await button.boundingBox();
      expect(start).not.toBeNull();
      expect(start!.x + start!.width).toBeLessThanOrEqual(width);
    }
    if (width <= 390) {
      const actions = page.locator(".overview-create");
      const create = await actions
        .getByRole("button", { name: "Create task" })
        .boundingBox();
      const build = await actions
        .getByRole("link", { name: "Start building" })
        .boundingBox();
      expect(build!.y).toBe(create!.y);
      expect(build!.height).toBeGreaterThanOrEqual(40);
      const assignee = rows.getByText(longOwner, { exact: true });
      await expect(assignee).toBeVisible();
      expect(
        await assignee.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(
      await page
        .locator(".team-table-scroll")
        .evaluate((e) => e.scrollWidth <= e.clientWidth),
    ).toBe(true);
  }
  await checkRegion(page, ".overview-page");
  const filters = page.getByRole("button", { name: "Filters", exact: true });
  await expect(filters).toHaveAttribute("aria-expanded", "false");
  await filters.click();
  await page.getByLabel("Filter by owner").selectOption("alice@example.com");
  await page.getByRole("button", { name: "Filters (1)", exact: true }).click();
  await expect(rows).toHaveCount(2);
});

test("a failed access check keeps tasks usable and can recover without reloading", async ({
  page,
}) => {
  await overview(page);
  let fail = true;
  await page.route("**/ui-api/projects/A/capabilities", (r) =>
    r.fulfill(
      fail
        ? { status: 404, json: { code: "NOT_FOUND" } }
        : { json: { can_start: true, can_import: false } },
    ),
  );
  await page.goto("/app/projects/A/team");
  await expect(
    page.getByText("Task actions are temporarily unavailable"),
  ).toBeVisible();
  await expect(page.locator(".team-table tbody tr")).toHaveCount(3);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Start work", exact: true }).first(),
  ).toBeDisabled();
  fail = false;
  await page.getByRole("button", { name: "Retry access check" }).click();
  await expect(
    page.getByText("Task actions are temporarily unavailable"),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Start work", exact: true }).first(),
  ).toBeEnabled();
});

test("keyboard users return to the task after closing its details", async ({
  page,
}) => {
  await overview(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/projects/A/team");
  const opener = page.getByRole("button", {
    name: "Build a welcome page",
    exact: true,
  });
  await opener.focus();
  await page.keyboard.press("Enter");
  const pane = page.getByRole("dialog");
  await expect(pane).toBeVisible();
  await expect.poll(async () => (await pane.boundingBox())?.x).toBeLessThan(1);
  await expect.poll(async () => (await pane.boundingBox())?.width).toBe(390);
  await page.keyboard.press("Escape");
  await expect(pane).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test("task tiles open details while execution actions remain independent", async ({
  page,
}) => {
  const fixture = await overview(page);
  await page.goto("/app/projects/A/team");
  const row = page.locator(".team-table tbody tr").first();
  await expect(page.locator(".team-table th")).toHaveText([
    "Task ID",
    "Task",
    "Priority",
    "Assignee",
    "Activity",
    "Actions",
  ]);
  await expect(row.locator("td").first()).toHaveText("#1");
  await expect(
    row.getByRole("button", { name: "Details", exact: true }),
  ).toHaveCount(0);
  await row.locator("td[data-label='Assignee']").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(
    page
      .getByRole("dialog")
      .getByRole("heading", { name: "Build a welcome page", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await row.getByRole("button", { name: "Start work", exact: true }).click();
  const startDialog = page.getByRole("dialog", { name: "Start work" });
  await expect(
    startDialog.getByText("Project Agent", { exact: true }).first(),
  ).toBeVisible();
  expect(fixture.starts()).toBe(0);
  await startDialog
    .getByRole("button", { name: "Start work", exact: true })
    .click();
  await expect(page).toHaveURL(/work\?work=work_welcome/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(fixture.starts()).toBe(1);
});

test("Overview offers explicit worker creation before dispatching", async ({
  page,
}) => {
  const fixture = await overview(page);
  await page.route("**/ui-api/workspaces?*", (route) =>
    route.fulfill({ json: { items: [] } }),
  );
  await page.goto("/app/projects/A/team");
  await page
    .locator(".team-table tbody tr")
    .first()
    .getByRole("button", { name: "Start work", exact: true })
    .click();
  const start = page.getByRole("dialog", { name: "Start work" });
  await expect(start.getByText(/Starts automatically/)).toBeVisible();
  await expect(
    start.getByRole("button", { name: "Start work", exact: true }),
  ).toBeEnabled();
  await start.getByText("Advanced options").click();
  await start.getByRole("button", { name: "Create worker" }).click();
  await expect(
    page.getByRole("dialog", { name: "Create worker" }),
  ).toBeVisible();
  expect(fixture.starts()).toBe(0);
});

test("activity pills distinguish execution states in both themes", async ({
  page,
}) => {
  const fixture = await overview(page);
  fixture.cards[0].work.state = "failed";
  fixture.cards[1].work.state = "awaiting_review";
  fixture.cards[2].work.state = "running";
  await page.goto("/app/projects/A/team");
  await expect(page.locator(".activity-failed")).toHaveText("Failed");
  await expect(page.locator(".activity-attention")).toHaveText(
    "Awaiting review",
  );
  await expect(page.locator(".activity-active")).toHaveText("Running");
  for (let i = 0; i < 2; i++) {
    await checkRegion(page, ".overview-page");
    if (i === 0) {
      await page
        .getByRole("button", { name: "Switch to light theme", exact: true })
        .click();
      await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
      await page.locator(".team-scopes").evaluate(async (scopes) => {
        await Promise.allSettled(
          scopes
            .getAnimations({ subtree: true })
            .map((animation) => animation.finished),
        );
      });
    }
  }
});

test("four project members see their own handoffs while the board refreshes", async ({
  browser,
  baseURL,
}) => {
  const cards = overviewCards();
  const [search, keyboard, welcome] = cards;
  Object.assign(welcome, { owner: "alice@example.com", owner_id: "alice" });
  Object.assign(welcome.work, { controller_id: "architect" });
  Object.assign(search, { owner: "alice@example.com", owner_id: "alice" });
  Object.assign(search.work, {
    controller_id: "alice",
    reviewer_id: "bob",
    state: "awaiting_review",
    latest_attempt_id: "attempt_review",
  });
  Object.assign(keyboard, {
    title: "Accept the integrated result",
    require_dependencies: true,
    owner: "tester@example.com",
    owner_id: "tester",
  });
  Object.assign(keyboard.work, { controller_id: "tester" });

  const actors = ["architect", "alice", "bob", "tester"];
  const pages = await Promise.all(
    actors.map(() => browser.newPage({ baseURL })),
  );
  try {
    await Promise.all(
      pages.map(async (page, index) => {
        await overview(page, true, actors[index], cards, [
          "architect",
          "tester",
        ]);
        await page.goto("/app/projects/A/team");
        await page.getByRole("button", { name: /^For me/ }).click();
      }),
    );
    const [architect, author, reviewer, tester] = pages;
    await expect(architect.locator(".team-table tbody tr")).toHaveCount(1);
    await expect(architect.locator(".team-table")).toContainText(welcome.title);
    await expect(author.locator(".team-table tbody tr")).toHaveCount(2);
    await author
      .getByRole("button", { name: /View activity for Build a welcome page/ })
      .click();
    await expect(
      author.getByRole("region", { name: "Execution", exact: true }),
    ).toContainText("architect@example.com");
    await author.keyboard.press("Escape");
    await expect(
      author.getByRole("link", { name: "View review", exact: true }),
    ).toBeVisible();
    await expect(reviewer.locator(".team-table tbody tr")).toHaveCount(1);
    await reviewer
      .getByRole("button", { name: /View activity for Add task search/ })
      .click();
    await expect(
      reviewer.getByRole("region", { name: "Execution", exact: true }),
    ).toContainText("You");
    await reviewer.keyboard.press("Escape");
    await expect(
      reviewer.getByRole("link", { name: "Review", exact: true }),
    ).toBeVisible();
    await expect(
      reviewer.getByRole("button", { name: /dependency warning/ }),
    ).toBeVisible();
    await expect(tester.locator(".team-table tbody tr")).toHaveCount(1);
    await expect(tester.locator(".team-table")).toContainText(keyboard.title);
    await expect(
      tester.getByRole("button", { name: /dependency warning/ }),
    ).toBeVisible();
    await expect(
      tester.getByRole("button", { name: "Start work" }),
    ).toBeDisabled();

    Object.assign(welcome, { stage: "done" });
    Object.assign(welcome.work, { state: "completed" });
    await reviewer.bringToFront();
    await expect(
      reviewer.getByRole("button", { name: /dependency warning/ }),
    ).toHaveCount(0, { timeout: 10_000 });
    Object.assign(search.work, { state: "changes_requested" });
    await author.bringToFront();
    await expect(
      author.getByRole("link", { name: "Revise", exact: true }),
    ).toBeVisible({ timeout: 10_000 });
    await reviewer.bringToFront();
    await expect(reviewer.locator(".team-table tbody tr")).toHaveCount(0, {
      timeout: 10_000,
    });

    Object.assign(search, { stage: "done" });
    Object.assign(search.work, { state: "completed" });
    await tester.bringToFront();
    await expect(
      tester.getByRole("button", { name: /dependency warning/ }),
    ).toHaveCount(0, { timeout: 10_000 });
    await expect(
      tester.getByRole("button", { name: "Start work" }),
    ).toBeEnabled();
  } finally {
    await Promise.all(pages.map((page) => page.close()));
  }
});

test("retrying a stale task edit preserves another member's saved description", async ({
  page,
}) => {
  const fixture = await overview(page);
  const card = fixture.cards[0];
  await page.goto("/app/projects/A/team?work=" + card.id);
  const details = page.getByRole("dialog");
  await details.getByRole("button", { name: "Edit", exact: true }).click();
  await details
    .getByRole("textbox", { name: "Task title" })
    .fill("Updated title");

  await page.route(
    "**/ui-api/board/" + card.id,
    async (route) => {
      if (route.request().method() === "POST") {
        expect(route.request().postDataJSON()).toMatchObject({
          revision: 1,
          title: "Updated title",
        });
        expect(route.request().postDataJSON()).not.toHaveProperty(
          "description",
        );
        card.description = "Description saved by another member.";
        card.revision++;
        return route.fulfill({
          status: 409,
          json: { code: "BOARD_REVISION_CONFLICT" },
        });
      }
      return route.fallback();
    },
    { times: 1 },
  );

  const save = details.getByRole("button", { name: "Save changes" });
  await save.click();
  await expect(save).toBeDisabled();
  await expect(
    details.getByRole("textbox", { name: "Task title" }),
  ).toHaveValue("Updated title");
  await details
    .getByRole("button", { name: "Load latest and discard draft" })
    .click();
  await expect(
    details.getByRole("textbox", { name: "Task description" }),
  ).toHaveValue("Description saved by another member.");
  await details
    .getByRole("textbox", { name: "Task title" })
    .fill("Updated title");
  await save.click();
  // The shared fixture fails its first title save so its recovery path is also exercised.
  await expect(details.getByRole("alert")).toBeVisible();
  await save.click();
  await expect(
    details.getByRole("heading", { name: "Updated title" }),
  ).toBeVisible();
  expect(card.description).toBe("Description saved by another member.");
});

test("task details always show the dependency graph for an unlinked task", async ({
  page,
}) => {
  const { cards } = await overview(page);
  const task = cards[1];
  task.dependencies = [];
  await page.goto("/app/projects/A/team?work=" + task.id);
  const details = page.getByRole("dialog", { name: "Task details" });
  const graph = details.getByRole("region", { name: "Dependency graph" });
  const current = graph.getByRole("button", { name: task.title });
  await expect(current).toBeVisible();
  await expect(current).toHaveAttribute("aria-pressed", "true");
  await expect(graph.locator(".activity-map-node")).toHaveCount(1);
  await expect(
    details.getByRole("button", { name: /^(View|Hide) graph$/ }),
  ).toHaveCount(0);

  await graph.getByRole("button", { name: "Entire project" }).press("Enter");
  await expect(graph.locator(".activity-map-node")).toHaveCount(cards.length);
  await page.setViewportSize({ width: 390, height: 844 });
  await graph.getByRole("button", { name: "Task dependencies" }).press("Enter");
  await expect(graph.locator(".activity-map-node")).toHaveCount(1);
  await expect(current).toBeVisible();
  expect(await details.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
});

test("long dependency paths go around tasks and open on the selected task", async ({
  page,
}) => {
  const example = overviewCards()[0];
  const tickets: [string, number[]][] = [
    ["Import Heathrow weather from NOAA", []],
    ["Chart the July heatwave", [1]],
    ["Map hot days across London", [1]],
    ["Design an offline weather explorer", []],
    ["Build the Rust desktop app", [2, 4]],
    ["Switch between Celsius and Fahrenheit", [5]],
    ["Test rounding and missing readings", [6]],
    ["Review the desktop build together", [6, 7]],
  ];
  const cards = tickets.map(([title, inputs], i) => ({
    ...example,
    id: "work_" + (i + 1),
    number: i + 1,
    title,
    dependencies: inputs.map((n) => "work_" + n),
    work: { ...example.work, id: "work_" + (i + 1) },
  }));
  await overview(page, true, "alice", cards);
  await page.goto("/app/projects/A/team?work=work_6");
  const graph = page.getByRole("region", { name: "Dependency graph" });
  const current = graph.getByRole("button", {
    name: cards[5].title,
    pressed: true,
  });
  await expect(current).toBeInViewport({ ratio: 1 });
  const graphLines = graph.locator("svg g path[stroke]");
  await expect(graphLines).toHaveCount(7);
  // Sample each drawn connection, including the bypasses from #4 to #5 and #6 to #8.
  const overlaps = await graphLines.evaluateAll((lines) => {
    const boxes = [
      ...document.querySelectorAll<HTMLElement>(".activity-map-node"),
    ];
    return lines.some((line) => {
      const path = line as SVGPathElement;
      const length = path.getTotalLength();
      for (let distance = 1; distance < length - 1; distance += 2) {
        const { x, y } = path.getPointAtLength(distance);
        if (
          boxes.some(
            (b) =>
              x > b.offsetLeft &&
              x < b.offsetLeft + b.offsetWidth &&
              y > b.offsetTop &&
              y < b.offsetTop + b.offsetHeight,
          )
        )
          return true;
      }
      return false;
    });
  });
  expect(overlaps).toBe(false);
  await graph.getByRole("button", { name: "Scroll graph left" }).press("Enter");
  await graph.getByRole("button", { name: "Scroll graph left" }).press("Enter");
  await expect(current).not.toBeInViewport();
  await graph
    .getByRole("button", { name: "Center current task" })
    .press("Enter");
  await expect(current).toBeInViewport({ ratio: 1 });
  await graph.getByRole("button", { name: "Enter fullscreen" }).press("Enter");
  await expect(
    graph.getByRole("button", { name: cards[7].title }),
  ).toBeInViewport({ ratio: 1 });
  await graph.getByRole("button", { name: "Exit fullscreen" }).press("Enter");
  await page.setViewportSize({ width: 320, height: 800 });
  await expect(current).toBeInViewport({ ratio: 1 });
  await graph.getByRole("button", { name: "Entire project" }).press("Enter");
  await expect(graph.locator(".activity-map-node")).toHaveCount(8);
  await expect(current).toBeInViewport({ ratio: 1 });
  await checkRegion(page, ".activity-map");
});

test("feature tasks keep secondary actions and history out of the way", async ({
  page,
}) => {
  const { cards } = await overview(page);
  const now = new Date().toISOString();
  Object.assign(cards[0].work, {
    file_space: "worktree",
    workspace_id: "ws_existing",
    latest_attempt_id: "attempt_one",
    state: "failed",
  });
  await page.route("**/ui-api/projects/A/features", (r) =>
    r.fulfill({
      json: {
        items: [
          {
            id: "feature_search",
            project_id: "A",
            title: "Find tasks from the dashboard",
            owner: "alice",
            risk: "local",
            brief: 1,
            revision: 1,
            stage: "building",
            updated_at: now,
            example:
              "Search by title and filter by owner without leaving the board.",
            services: ["Dashboard"],
            test_services: ["Search"],
            contracts: [],
            work_ids: cards.map((c) => c.id),
            history: [
              {
                action: "decision",
                actor: "alice",
                brief: 1,
                at: now,
                note: "Keep the current filter when switching tasks.",
              },
            ],
          },
        ],
      },
    }),
  );
  await page.goto("/app/projects/A/team?feature=feature_search");
  const dialog = page.getByRole("dialog");
  const history = dialog.getByRole("button", { name: /Decisions and history/ });
  await expect(history).toHaveAttribute("aria-expanded", "false");
  const entry = dialog.getByText(
    "Keep the current filter when switching tasks.",
  );
  await expect(entry).toBeHidden();
  const actions = dialog.getByRole("button", { name: "Actions for task #2" });
  await actions.press("Enter");
  await expect(
    page.getByRole("menuitem", { name: "Checkout files" }),
  ).toHaveAttribute("href", /work_search/);
  await expect(
    page.getByRole("menuitem", { name: "Open terminal" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(actions).toBeFocused();
  await history.press("Enter");
  await expect(entry).toBeVisible();
  await page.setViewportSize({ width: 320, height: 800 });
  expect(
    await dialog
      .locator(".feature-scroll")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
});

test("Activity presents prerequisites and owners without expanding the overview row", async ({
  page,
}) => {
  const fixture = await overview(page);
  const [search, keyboard, welcome] = fixture.cards;
  Object.assign(welcome, { owner: "architect@example.com", stage: "done" });
  Object.assign(welcome.work, { state: "completed" });
  Object.assign(search, { owner: "bob@example.com" });
  Object.assign(keyboard, {
    owner: "tester@example.com",
    require_dependencies: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/projects/A/team");
  const row = page.getByRole("row").filter({ hasText: keyboard.title });
  await expect(row).not.toContainText("unfinished dependency");
  await row
    .getByRole("button", { name: /Not started, dependency warning/ })
    .click();
  const activity = page.getByRole("dialog", { name: "Task details" });
  await expect(
    activity.getByRole("region", { name: "Dependencies", exact: true }),
  ).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(
    activity.getByRole("region", { name: "Task content" }),
  ).toBeAttached();
  await expect(
    activity.getByRole("complementary", { name: "Task properties" }),
  ).toBeAttached();
  const graph = activity.getByRole("region", { name: "Dependency graph" });
  const inspector = activity.getByRole("region", {
    name: "Selected task activity",
  });
  await expect(graph).toBeVisible();
  const dependencies = activity.getByRole("region", {
    name: "Dependencies",
    exact: true,
  });
  await expect(
    dependencies.getByRole("link", { name: /Add task search/ }),
  ).toBeVisible();
  await expect(dependencies).toContainText("bob@example.com");
  await expect(dependencies.getByRole("checkbox")).toHaveCount(0);
  await expect(
    activity.getByRole("button", { name: "Start work" }),
  ).toBeDisabled();
  expect(await activity.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(
    true,
  );
  await checkRegion(page, ".activity-map");
  await expect(graph.locator(".activity-map-node")).toHaveCount(3);
  await expect(
    graph.getByRole("button", {
      name: /Build a welcome page.*architect@example.com/,
    }),
  ).toBeVisible();
  await graph.getByRole("button", { name: /Add task search/ }).click();
  await expect(
    inspector.getByRole("heading", { name: search.title }),
  ).toBeVisible();
  await expect(inspector).toContainText("bob@example.com");
  await inspector.getByRole("button", { name: "Open task" }).click();
  await expect(
    activity.getByRole("heading", { name: search.title, exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(graph).toBeVisible();
  await expect(
    graph.getByRole("button", { name: /Check keyboard navigation/ }),
  ).toBeVisible();
  await activity.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Activity", exact: true }).click();
  await expect(
    activity.getByRole("button", { name: "Entire project" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("dialog")).toHaveCount(1);
});

test("resizes the task description without disturbing a draft", async ({
  page,
}) => {
  await overview(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/app/projects/A/team?work=work_search");
  const details = page.getByRole("dialog", { name: "Task details" });
  const grip = details.getByRole("separator", {
    name: "Resize task description",
  });
  await expect(grip).toHaveAttribute("aria-valuenow", "960");
  await details.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = details.getByRole("textbox", { name: "Task description" });
  await editor.fill("Work in progress");
  const initial = await editor.evaluate((el) => el.clientWidth);
  await grip.hover();
  await page.mouse.down();
  const pos = (await grip.boundingBox())!;
  await page.mouse.move(pos.x + pos.width / 2 - 144, pos.y + pos.height / 2, {
    steps: 4,
  });
  await page.mouse.up();
  await expect(grip).toHaveAttribute("aria-valuenow", "1104");
  await expect
    .poll(() => editor.evaluate((el) => el.clientWidth))
    .toBeGreaterThan(initial + 100);
  await expect(editor).toHaveValue("Work in progress");
  await grip.press("ArrowRight");
  await expect(grip).toHaveAttribute("aria-valuenow", "1092");
  await page.reload();
  await expect(grip).toHaveAttribute("aria-valuenow", "1092");
  await grip.dblclick();
  await expect(grip).toHaveAttribute("aria-valuenow", "960");
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(grip).toBeHidden();
  await expect(details).toHaveCSS("width", "390px");
});

test("eight members can see four service scopes, overlapping contracts, decisions and retests", async ({
  page,
}) => {
  const people = ["maya", "sam", "jo", "lena", "ali", "eva"];
  const cards = overviewCards();
  Object.assign(cards[0].work, {
    state: "awaiting_review",
    file_space: "worktree",
    controller_id: "maya",
    reviewer_id: "sam",
    latest_attempt_id: "attempt_one",
  });
  Object.assign(cards[1].work, {
    state: "awaiting_review",
    file_space: "worktree",
    controller_id: "ali",
    reviewer_id: "sam",
    latest_attempt_id: "attempt_two",
  });
  await overview(page, true, "sam", cards, people);
  const repositories = ["Orders", "Stock", "Billing", "Mail"].map((name) => ({
    name,
  }));
  const common = {
    project_id: "A",
    revision: 1,
    brief: 1,
    example: "Confirm expected behavior",
    risk: "shared",
    history: [],
    updated_at: new Date(Date.now() - 45 * 60000).toISOString(),
    stage: "building",
    work_ids: [] as string[],
    test_services: [] as string[],
    contracts: [] as string[],
  };
  const features = [
    {
      ...common,
      id: "f1",
      title: "Cancel an order",
      owner: "maya",
      reviewer: "sam",
      services: ["Orders", "Billing"],
      test_services: ["Stock", "Mail"],
      contracts: ["OrderStatusChanged.v1"],
      work_ids: [cards[0].id],
      stage: "testing",
      snapshot: {
        number: 1,
        brief: 1,
        versions: { [cards[0].id]: "v1" },
        attempts: { [cards[0].id]: "attempt_one" },
        repositories: ["Billing", "Orders"].map((name) => ({
          name,
          tree: "tree-" + name,
          target: "main",
          changed: true,
        })),
        test_plan: "Cancel an order and check inventory and billing",
      },
      changed_services: ["Billing", "Orders"],
    },
    {
      ...common,
      id: "f2",
      title: "Split a shipment",
      owner: "jo",
      reviewer: "lena",
      services: ["Orders", "Stock"],
      test_services: ["Mail"],
      contracts: ["OrderStatusChanged.v1"],
    },
    {
      ...common,
      id: "f3",
      title: "Retry a payment",
      owner: "ali",
      reviewer: "sam",
      services: ["Billing"],
      test_services: ["Orders"],
      work_ids: [cards[1].id],
      stage: "changes_requested",
      changed_services: ["Stock"],
    },
    {
      ...common,
      id: "f4",
      title: "Resend a receipt",
      owner: "eva",
      services: ["Mail"],
      test_services: ["Billing"],
      stage: "draft",
    },
  ];
  await page.route("**/ui-api/projects", (r) =>
    r.fulfill({ json: { items: [{ id: "A", name: "Shop", repositories }] } }),
  );
  await page.route("**/ui-api/projects/A/features", (r) =>
    r.fulfill({ json: { items: features } }),
  );
  await page.goto("/app/projects/A/team");
  const table = page.getByRole("table", {
    name: "Service changes and next actions",
  });
  const rows = table.locator(".feature-row");
  await expect(rows).toHaveCount(4);
  await expect(table.getByRole("columnheader")).toHaveText([
    "Feature and owner",
    "Orders",
    "Stock",
    "Billing",
    "Mail",
    "Next action",
  ]);
  const cancel = rows.filter({ hasText: "Cancel an order" });
  await expect(cancel).toContainText("Test the example");
  await expect(cancel).toContainText("You");
  await expect(
    cancel.locator('[data-service="Orders"] [data-overlap=true]'),
  ).toContainText("Changed");
  await expect(rows.filter({ hasText: "Retry a payment" })).toContainText(
    "Unplanned",
  );
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(table).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(await table.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await checkRegion(page, ".feature-board");
  await page.getByRole("button", { name: /^Needs me/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(cancel).toBeVisible();
  await expect(page.locator(".contract-overlap")).toContainText(
    "Split a shipment",
  );
  const contracts = page.locator(".contract-overlap");
  await contracts.locator("summary").press("Enter");
  await expect(
    contracts.getByRole("button", { name: /Split a shipment/ }),
  ).toBeVisible();
  await page.getByText("Service key", { exact: true }).press("Enter");
  await expect(page.getByText("Unplanned · Outside scope")).toBeVisible();
  await page
    .getByRole("button", { name: "1 task for Cancel an order" })
    .click();
  await expect(
    table.getByRole("link", { name: "View review", exact: true }),
  ).toHaveAttribute("href", /view=review/);
  await page.getByRole("button", { name: /^Watching/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Retry a payment");
  await page.getByRole("button", { name: /^Unclaimed/ }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Resend a receipt");
  await page.getByRole("button", { name: /^Open / }).click();
  await page
    .getByRole("searchbox", { name: "Find features" })
    .fill("OrderStatusChanged");
  await expect(rows).toHaveCount(2);
  await page
    .getByRole("navigation", { name: "Overview views" })
    .getByRole("button", { name: /Tasks/ })
    .click();
  await page.getByRole("button", { name: /^For me/ }).click();
  await expect(page.locator(".team-table tbody tr")).toHaveCount(1);
  await page.getByRole("link", { name: "View review", exact: true }).click();
  await expect(page).toHaveURL(/work\?work=work_search&view=review/);
  await expect(
    page.getByRole("region", { name: "Thread review" }),
  ).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("button", { name: /^For me/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("an abandoned decision stays blocked, but a dependency can explicitly allow work before integration", async ({
  page,
}) => {
  const fixture = await overview(page);
  const [search, , dependency] = fixture.cards;
  dependency.work.state = "closed";
  dependency.stage = "done";
  Object.assign(search, { dependency_modes: { [dependency.id]: "decision" } });
  await page.goto("/app/projects/A/team?work=" + search.id);
  const dialog = page.getByRole("dialog", { name: "Task details" });
  await expect(
    dialog.getByRole("button", { name: "Start work" }),
  ).toBeDisabled();
  await expect(
    dialog.getByText(/Waiting for a required decision/),
  ).toBeVisible();
  await dialog.getByLabel("Dependency rule for #1").selectOption("integrated");
  await expect(
    dialog.getByRole("button", { name: "Start work" }),
  ).toBeEnabled();
  expect(fixture.edits.at(-1)).toMatchObject({
    dependency_modes: { [dependency.id]: "integrated" },
  });
});

test("a private-file review opens files while planning changes stay separate from the last instruction", async ({
  page,
}) => {
  const fixture = await overview(page);
  const card = fixture.cards[0];
  Object.assign(card.work, {
    state: "awaiting_review",
    latest_attempt_id: "attempt_one",
    controller_id: "alice",
    file_space: "worker",
    specification_path: "work-requests/saved.md",
  });
  await page.route("**/ui-api/work-items/*/instruction?*", (r) =>
    r.fulfill({
      json: {
        project_id: "A",
        work_item_id: card.id,
        instruction: "Inspect the original sample.",
      },
    }),
  );
  await page.goto("/app/projects/A/team");
  await expect(
    page.getByRole("link", { name: "Review", exact: true }),
  ).toHaveAttribute("href", /view=files/);
  await page.getByRole("button", { name: card.title, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Task details" });
  await dialog.getByText("Last instruction sent to the agent").click();
  await expect(dialog.getByText("Inspect the original sample.")).toBeVisible();
  await dialog.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(dialog.getByText(/Edits update the plan only/)).toBeVisible();
  expect(fixture.starts()).toBe(0);
});

test("an untitled team task never uses private messages as the title or description", async ({
  page,
}) => {
  const { cards } = await overview(page);
  const card = cards[0];
  Object.assign(card, { title: "", description: undefined });
  Object.assign(card.work, {
    state: "awaiting_review",
    latest_attempt_id: "attempt_one",
    controller_id: "alice",
    chat_access: "owner",
    specification_path: "work-requests/saved.md",
  });
  const reads: string[] = [];
  await page.route("**/ui-api/work-items/*/instruction?*", (r) => {
    reads.push(r.request().url());
    return r.fulfill({
      json: {
        project_id: "A",
        work_item_id: card.id,
        instruction: "Private investigation notes",
      },
    });
  });
  await page.goto("/app/projects/A/team?work=" + card.id);
  const dialog = page.getByRole("dialog", { name: "Task details" });
  await expect(
    dialog.getByRole("heading", { name: "Untitled task" }),
  ).toBeVisible();
  await expect(dialog.getByText("No description yet.")).toBeVisible();
  expect(reads).toEqual([]);
  await dialog
    .getByText("Last instruction sent to the agent · Private")
    .click();
  await expect(dialog.getByText("Private investigation notes")).toBeVisible();
  await dialog.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(dialog.getByLabel("Task title", { exact: true })).toHaveValue(
    "",
  );
  await expect(
    dialog.getByLabel("Task description", { exact: true }),
  ).toHaveValue("");
  await expect(
    dialog.getByRole("button", { name: "Save changes" }),
  ).toBeDisabled();
});

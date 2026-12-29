import { test, expect, type Page } from "@playwright/test";
import type { Action } from "../src/features/today/api";
import { checkAccessibility } from "./accessibility";
import { mockSession } from "./session";

async function setup(page: Page, enabled = true) {
  await mockSession(page, {
    id: "user_a",
    name: "Alice",
    email: "alice@example.com",
  });
  const items: Action[] = [
    {
      id: "a",
      action: "Check readiness",
      project: "Shop",
      project_id: "shop",
      feature: "feature_one",
      title: "Guest checkout",
    },
    {
      id: "b",
      action: "Review changes",
      project: "Shop",
      project_id: "shop",
      work: "work_one",
      number: 42,
      view: "review",
      title: "Retry payment",
    },
    {
      id: "c",
      action: "Investigate failure",
      project: "Research",
      project_id: "research",
      work: "work_two",
      number: 7,
      title: "Search experiment",
    },
  ];
  let revision = 1;
  await page.route("**/ui-api/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/ui-api/projects")
      return route.fulfill({ json: { items: [], today_enabled: enabled } });
    if (path === "/ui-api/today/order") {
      expect(req.method()).toBe("POST");
      expect(req.headers()["x-workbench-request"]).toBe("1");
      const move = req.postDataJSON();
      expect(move.revision).toBe(revision);
      const [item] = items.splice(
        items.findIndex((x) => x.id === move.id),
        1,
      );
      items.splice(
        move.before === null
          ? items.length
          : items.findIndex((x) => x.id === move.before),
        0,
        item,
      );
      revision++;
    }
    if (path === "/ui-api/today" || path === "/ui-api/today/order")
      return route.fulfill({ json: { items, revision } });
    return route.fulfill({ json: { items: [] } });
  });
  return items;
}

test("Today preserves personal order and links to the source", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/app/");
  await expect(
    page.getByRole("heading", { name: "Today", level: 1 }),
  ).toBeVisible();
  const list = page.getByRole("list", { name: "My actions" });
  const rows = list.getByRole("listitem");
  await expect(rows).toHaveCount(3);
  await expect(
    list.getByRole("link", { name: /Open feature/ }),
  ).toHaveAttribute("href", "/app/projects/shop/team?feature=feature_one");
  await expect(list.getByRole("link", { name: /Open thread/ })).toHaveAttribute(
    "href",
    "/app/projects/research/work?work=work_two",
  );
  const handle = page.getByRole("button", {
    name: "Reorder Shop Guest checkout",
  });
  await handle.press("ArrowDown");
  await expect(rows.nth(1)).toContainText("Guest checkout");
  await expect(handle).toBeFocused();
  await page.reload();
  await expect(rows.nth(1)).toContainText("Guest checkout");
  await handle.dragTo(rows.last(), { targetPosition: { x: 30, y: 60 } });
  await expect(rows.last()).toContainText("Guest checkout");
  await expect(
    rows.first().getByRole("link", {
      name: /Retry payment.*Review changes.*Open review/,
    }),
  ).toHaveAttribute("href", /shop\/work\?.*work=work_one.*view=review/);
  await handle.click();
  await page
    .getByRole("button", { name: "Move Shop Guest checkout up" })
    .click();
  await expect(rows.nth(1)).toContainText("Guest checkout");
});

test("Today handles a stale move and service failure", async ({ page }) => {
  await setup(page);
  await page.route("**/ui-api/today/order", (route) =>
    route.fulfill({ status: 409, json: { code: "TODAY_CHANGED" } }),
  );
  await page.goto("/app/today");
  await page
    .getByRole("button", { name: "Reorder Research #7" })
    .press("ArrowUp");
  await expect(page.getByText(/The list changed/)).toBeVisible();
  await page.route("**/ui-api/today", (route) =>
    route.fulfill({ status: 503, json: { code: "TODAY_UNAVAILABLE" } }),
  );
  await page.getByRole("button", { name: "Refresh Today" }).click();
  await expect(page.getByText("Your actions are unavailable.")).toBeVisible();
  await expect(page.getByRole("list", { name: "My actions" })).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Open Projects" }),
  ).toHaveAttribute("href", "/app/projects");
});

test("the overview is home even without the optional action service", async ({
  page,
}) => {
  await setup(page, false);
  let actionRequests = 0;
  page.on("request", (req) => {
    if (req.url().endsWith("/ui-api/today")) actionRequests++;
  });
  await page.goto("/app/");
  await expect(
    page.getByRole("heading", { name: "Today", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Open Projects" }).click();
  await expect(page).toHaveURL("/app/projects");
  await expect(
    page.getByRole("heading", { name: "Projects", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Today", exact: true }).press("Enter");
  await expect(
    page.getByRole("heading", { name: "Today", exact: true }),
  ).toBeFocused();
  expect(actionRequests).toBe(0);
});

test("work refresh recovers without losing available actions", async ({
  page,
}) => {
  await setup(page);
  let unavailable = true;
  await page.route("**/ui-api/today/work", (route) =>
    unavailable
      ? route.fulfill({ status: 503, json: { code: "STORAGE_UNAVAILABLE" } })
      : route.fulfill({
          json: {
            items: [
              {
                project_id: "shop",
                id: "work_plan",
                title: "Plan checkout",
                state: "planned",
                profile: "software",
                target: "task",
                updated_at: new Date().toISOString(),
              },
            ],
          },
        }),
  );
  await page.goto("/app/");
  await expect(page.getByRole("alert")).toContainText(
    "Your work, conversations and workspaces are unavailable",
  );
  await expect(page.getByRole("list", { name: "My actions" })).toBeVisible();
  unavailable = false;
  await page.getByRole("button", { name: "Refresh Today" }).press("Enter");
  await expect(
    page.getByRole("link", { name: /Plan checkout/ }),
  ).toHaveAttribute("href", "/app/projects/shop/team?work=work_plan");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

for (const width of [360, 1440]) {
  test(`personal work and workspace shortcuts at ${width}px`, async ({
    page,
  }) => {
    await setup(page);
    await page.setViewportSize({ width, height: 900 });
    await page.route("**/ui-api/projects", (route) =>
      route.fulfill({
        json: {
          items: [
            { id: "shop", name: "Shop" },
            { id: "research", name: "Research" },
          ],
          today_enabled: true,
        },
      }),
    );
    const thread = {
      id: "work_one",
      project_id: "shop",
      title: "Retry payment",
      number: 42,
      profile: "software",
      space_id: "main",
      space_name: "Checkout flow",
      state: "awaiting_review",
      target: "review",
      chat: {},
    };
    const items = [
      thread,
      {
        ...thread,
        id: "work_two",
        project_id: "research",
        title: "",
        number: 7,
        space_name: "Search quality",
        state: "failed",
        profile: "data-science",
        target: "workspace",
      },
      {
        ...thread,
        id: "work_three",
        title: "Validate the shipping address",
        number: 38,
        state: "completed",
        target: "workspace",
      },
      {
        ...thread,
        id: "work_four",
        project_id: "research",
        title: "Compare ranking models",
        number: 12,
        space_name: "Search quality",
        state: "running",
        profile: "data-science",
        target: "workspace",
      },
    ].map((item, i) => ({
      ...item,
      updated_at: new Date(
        Date.now() - [1800000, 3600000, 86400000, 120000][i],
      ).toISOString(),
    }));
    await page.route("**/ui-api/today/work", (route) =>
      route.fulfill({ json: { items } }),
    );
    await page.goto("/app/");
    const work = page.getByRole("region", { name: "My work", exact: true });
    const spaces = page.getByRole("region", { name: "My workspaces" });
    await expect(work.getByRole("link").first()).toContainText(
      "Compare ranking models",
    );
    await expect(work.getByRole("link").first()).toHaveAttribute(
      "href",
      /research\/work\?work=work_four&view=workspace/,
    );
    await expect(work.getByText("Running")).toBeVisible();
    await expect(
      work.getByRole("link", { name: /Search quality.*Research #7/ }),
    ).toBeVisible();
    await expect(page.locator("main section.dashboard-panel")).toHaveCount(5);
    await expect(spaces.getByRole("link")).toHaveCount(2);
    const search = spaces.getByRole("link", { name: /Search quality/ });
    await expect(search).toContainText("2 agents");
    await expect(search).toContainText("1 running");
    await expect(search).toHaveAttribute(
      "href",
      "/app/projects/research/build?space=main",
    );
    await expect(page.getByRole("list", { name: "My actions" })).toBeVisible();
    await checkAccessibility(page, `Today with active work at ${width}px`);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await work.getByRole("button", { name: "Done 1" }).press("Enter");
    await expect(work.getByRole("link")).toHaveText(
      /Validate the shipping address/,
    );
    const filter = page.getByRole("combobox", {
      name: "Filter Today by project",
    });
    const projects = page.getByRole("region", { name: "My projects" });
    const actions = page.getByRole("region", { name: "Needs attention" });
    await expect(
      page.locator("main section.dashboard-panel").first(),
    ).toHaveAccessibleName("Needs attention");
    await expect(
      projects.getByRole("link", { name: /Shop 1 open/ }),
    ).toBeVisible();
    await expect(
      projects.getByRole("link", { name: /Research 2 open/ }),
    ).toBeVisible();
    await filter.selectOption("research");
    await expect(work.getByRole("link")).toHaveCount(2);
    await expect(spaces.getByRole("link")).toHaveCount(1);
    await expect(actions.getByRole("link")).toHaveCount(1);
    await expect(actions.getByRole("link")).toContainText("Research #7");
    await expect(projects.getByRole("heading", { level: 3 })).toHaveText(
      "Research",
    );
    await expect(
      page.getByRole("link", { name: "Start building" }),
    ).toHaveAttribute("href", "/app/projects/research/build");
    await page.getByRole("button", { name: "Refresh Today" }).press("Enter");
    await expect(filter).toHaveValue("research");
    await filter.selectOption("");
    await expect(actions.getByRole("link")).toHaveCount(3);
    await expect(
      page.getByRole("region", { name: "Conversations" }).getByRole("link"),
    ).toHaveCount(4);
    await expect(page.locator("main section.dashboard-panel")).toHaveCount(5);
    await page.getByRole("button", { name: "Start building" }).click();
    await expect(page.getByRole("menuitem", { name: "Shop" })).toHaveAttribute(
      "href",
      "/app/projects/shop/build",
    );
    await page.keyboard.press("Escape");
    await search.press("Enter");
    await expect(page).toHaveURL("/app/projects/research/build?space=main");
  });
}

test.describe("phone", () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });
  test("tap controls reorder actions", async ({ page }) => {
    await setup(page);
    await page.goto("/app/today");
    await page.getByRole("button", { name: "Reorder Research #7" }).tap();
    await page.getByRole("button", { name: "Move Research #7 up" }).tap();
    await expect(
      page
        .getByRole("list", { name: "My actions" })
        .getByRole("listitem")
        .nth(1),
    ).toContainText("Research #7");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(360);
  });
});

for (const width of [360, 1280]) {
  test(`dragging previews the order and Escape restores it at ${width}px`, async ({
    page,
  }) => {
    await setup(page);
    await page.setViewportSize({ width, height: 740 });
    let writes = 0;
    page.on("request", (req) => {
      if (req.url().endsWith("/today/order")) writes++;
    });
    await page.goto("/app/today");
    const list = page.getByRole("list", { name: "My actions" });
    const rows = list.getByRole("listitem");
    await expect(rows).toHaveCount(3);
    const first = (await rows.first().boundingBox())!;
    const second = (await rows.nth(1).boundingBox())!;
    const grip = page.getByRole("button", {
      name: "Reorder Shop Guest checkout",
    });
    const box = (await grip.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    if (width === 1280) expect(first.width).toBeGreaterThan(768);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 15);
    await expect
      .poll(async () => (await rows.first().boundingBox())!.y)
      .toBeCloseTo(first.y + 15, 0);
    const lifted = (await rows.first().boundingBox())!;
    expect(lifted.x).toBeLessThan(first.x);
    expect(lifted.x).toBeGreaterThanOrEqual(0);
    expect(lifted.x + lifted.width).toBeLessThanOrEqual(width);
    expect(lifted.height).toBe(first.height);
    expect((await grip.boundingBox())!.x).toBe(box.x);
    await page.mouse.move(x, y + second.height, { steps: 5 });
    await expect
      .poll(async () => (await rows.nth(1).boundingBox())!.y)
      .toBeCloseTo(first.y, 0);
    expect(writes).toBe(0);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect
      .poll(async () => (await rows.first().boundingBox())!.y)
      .toBeCloseTo(first.y, 0);
    await expect(rows.first()).toContainText("Guest checkout");
    expect(writes).toBe(0);
  });
}

test("the dropped order stays visible while saving", async ({ page }) => {
  await setup(page);
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route("**/ui-api/today/order", async (route) => {
    await pending;
    await route.fallback();
  });
  await page.goto("/app/today");
  const list = page.getByRole("list", { name: "My actions" });
  const first = list.getByRole("listitem").first();
  const handle = page.getByRole("button", { name: "Reorder Research #7" });
  await handle.dragTo(first, { targetPosition: { x: 30, y: 8 } });
  try {
    await expect(list).toHaveAttribute("aria-busy", "true");
    await expect(first).toContainText("Research #7");
  } finally {
    finish();
  }
  await expect(list).toHaveAttribute("aria-busy", "false");
  await expect(first).toContainText("Research #7");
});

test("filtered moves preserve the order of actions from other projects", async ({
  page,
}) => {
  const items = await setup(page);
  const shop = items[1];
  const research = items[2];
  items.splice(1, 0, { ...research, id: "d", number: 8 });
  items.push(
    { ...shop, id: "e", number: 43 },
    { ...shop, id: "f", number: 44 },
  );
  await page.route("**/ui-api/projects", (route) =>
    route.fulfill({
      json: {
        items: [
          { id: "shop", name: "Shop" },
          { id: "research", name: "Research" },
        ],
        today_enabled: true,
      },
    }),
  );
  await page.goto("/app/");
  const rows = page
    .getByRole("list", { name: "My actions" })
    .getByRole("listitem");
  await expect(rows).toHaveCount(5);
  const last = page.getByRole("button", { name: "Reorder Shop #43" });
  await last.press("ArrowDown");
  await expect(rows).toHaveCount(6);
  await expect(rows.last()).toContainText("Shop #43");
  await expect(last).toBeFocused();
  await page.getByRole("button", { name: "Show less" }).click();
  await expect(rows).toHaveCount(5);
  const filter = page.getByRole("combobox", {
    name: "Filter Today by project",
  });
  await filter.selectOption("shop");
  await expect(rows).toHaveCount(4);
  const handle = page.getByRole("button", {
    name: "Reorder Shop Guest checkout",
  });
  await handle.press("ArrowDown");
  await expect(rows.nth(1)).toContainText("Guest checkout");
  await expect(handle).toBeFocused();
  await filter.selectOption("");
  await expect(rows.nth(0)).toContainText("Research #8");
  await expect(rows.nth(1)).toContainText("Shop #42");
  await expect(rows.nth(2)).toContainText("Guest checkout");
  await expect(rows.nth(3)).toContainText("Research #7");
  await page.getByRole("button", { name: "Show all 6 actions" }).press("Enter");
  await expect(rows).toHaveCount(6);
});

test("rename a private workspace from Today without reading any thread", async ({
  page,
}) => {
  await setup(page, false);
  await page.setViewportSize({ width: 320, height: 850 });
  const projects = [
    { id: "shop", name: "Shop" },
    { id: "research", name: "Research" },
  ];
  await page.route("**/ui-api/projects", (route) =>
    route.fulfill({ json: { items: projects } }),
  );
  let name = "New workspace";
  const activity: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      path.startsWith("/ui-api/projects/") ||
      path.startsWith("/ui-api/work-items")
    )
      activity.push(path);
  });
  await page.route("**/ui-api/today/work", (route) =>
    route.fulfill({
      json: {
        items: projects.map((p, i) => ({
          project_id: p.id,
          id: "work_" + i,
          number: 7 + i,
          profile: "data-science",
          state: "running",
          target: "workspace",
          updated_at: new Date().toISOString(),
          space_id: "main",
          space_name: i === 0 ? name : "New workspace",
        })),
      },
    }),
  );
  await page.route("**/ui-api/projects/shop/build-spaces", (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({
      id: "main",
      name: "Payment checks",
    });
    name = "Payment checks";
    return route.fulfill({ json: { id: "main", name, work_ids: ["work_0"] } });
  });
  await page.goto("/app/");
  const spaces = page.getByRole("region", { name: "My workspaces" });
  await expect(
    spaces.getByRole("link", { name: /Research workspace.*Shop #7/ }),
  ).toBeVisible();
  const rename = spaces.getByRole("button", {
    name: "Rename workspace in Shop #7",
  });
  await rename.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Rename workspace" });
  const input = dialog.getByRole("textbox", { name: "Private workspace name" });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("New workspace");
  await input.fill(" ");
  await expect(
    dialog.getByRole("button", { name: "Save name" }),
  ).toBeDisabled();
  await input.fill(" Payment checks ");
  await input.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(
    spaces.getByRole("link", { name: /Payment checks.*Shop/ }),
  ).toBeVisible();
  await expect(
    spaces.getByRole("link", { name: /Research workspace.*Research #8/ }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "My work", exact: true })
      .getByRole("link", { name: /Payment checks.*Shop #7/ }),
  ).toBeVisible();
  expect(activity).toEqual(["/ui-api/projects/shop/build-spaces"]);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
});

async function conversations(page: Page) {
  await setup(page, false);
  const projects = [
    { id: "shop", name: "Shop" },
    { id: "research", name: "Research" },
  ];
  const now = new Date().toISOString();
  const agent = {
    id: "work_owner",
    project_id: "shop",
    state: "running",
    profile: "software",
    updated_at: now,
    number: 9,
    target: "workspace",
    space_name: "Checkout",
    space_id: "main",
    chat: { has_request: true, pinned: false },
  };
  const design = [
    { project_id: "research", id: "branch", title: "Map layout", pinned: true },
    { project_id: "shop", id: "", title: "Main conversation" },
  ];
  const reads: string[] = [];
  await page.route("**/ui-api/projects", (route) =>
    route.fulfill({ json: { items: projects } }),
  );
  await page.route("**/ui-api/today/work", (route) =>
    route.fulfill({
      json: {
        items: [
          agent,
          {
            ...agent,
            project_id: "research",
            id: "work_b",
            title: "Cohort trends",
            state: "completed",
            number: 12,
            profile: "data-science",
          },
          {
            ...agent,
            id: "work_shared",
            target: "review",
            title: "Teammate's review",
            chat: undefined,
            space_id: undefined,
          },
          {
            ...agent,
            id: "work_planned",
            target: "task",
            title: "Assigned plan",
            chat: undefined,
            space_id: undefined,
          },
          {
            ...agent,
            id: "work_draft",
            target: "conversation",
            number: 19,
            state: "draft",
            chat: {},
            space_id: undefined,
            space_name: undefined,
          },
        ],
        design_threads: design,
      },
    }),
  );
  await page.route("**/ui-api/work-items/*/instruction?**", (route) => {
    const url = new URL(route.request().url());
    reads.push(url.pathname);
    expect(url.searchParams.get("project_id")).toBe("shop");
    expect(url.searchParams.get("revision")).toBe("first");
    return route.fulfill({
      json: {
        project_id: "shop",
        work_item_id: "work_owner",
        instruction: "Support two delivery addresses\nPrivate second line",
      },
    });
  });
  await page.route(
    "**/ui-api/projects/shop/conversation-preferences",
    (route) => {
      expect(route.request().method()).toBe("POST");
      expect(route.request().postDataJSON()).toEqual({
        key: "work:work_owner",
        pinned: true,
      });
      agent.chat.pinned = true;
      return route.fulfill({ json: { pins: ["work:work_owner"] } });
    },
  );
  await page.goto("/app/");
  const card = page.getByRole("region", { name: "Conversations", exact: true });
  await expect(card).toBeVisible();
  return { card, reads };
}

for (const width of [320, 1440]) {
  test(`Today shows my private agent and Design conversations at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const { card, reads } = await conversations(page);
    const rows = card.getByRole("link");
    await expect(rows).toHaveCount(4);
    await expect(rows.first()).toHaveAttribute(
      "href",
      "/app/projects/research/conversations?view=conversation&thread=branch",
    );
    await expect(
      card.getByRole("link", { name: /Checkout.*Shop #9/ }),
    ).toHaveAttribute(
      "href",
      /shop\/work\?.*work=work_owner.*view=conversation/,
    );
    await expect(
      card.getByRole("link", { name: /Cohort trends/ }),
    ).toBeVisible();
    await expect(
      card.getByRole("button", { name: "Browse all 5 conversations" }),
    ).toBeVisible();
    expect(reads).toEqual([]);
    await card
      .getByRole("button", { name: /Pin thread Checkout/ })
      .press("Enter");
    await expect(rows.first()).toContainText("Checkout");
    await expect(
      card.getByRole("button", { name: /Unpin thread Checkout/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await card
      .getByRole("button", { name: "Search conversations" })
      .press("Enter");
    const search = card.getByRole("searchbox", {
      name: "Search conversations",
    });
    await expect(search).toBeFocused();
    await expect(
      card.getByText("Support two delivery addresses"),
    ).toBeVisible();
    expect(reads).toEqual(["/ui-api/work-items/work_owner/instruction"]);
    await expect(card).not.toContainText("Private second line");
    await expect(card).not.toContainText("Teammate's review");
    await expect(card).not.toContainText("Assigned plan");
    await expect(rows).toHaveCount(5);
    await expect(
      card.getByRole("link", { name: /Main conversation/ }),
    ).toHaveAttribute(
      "href",
      "/app/projects/shop/conversations?view=conversation",
    );
    await checkAccessibility(page, `Today conversation search at ${width}px`);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await search.fill("DELIVERY");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText("Support two delivery addresses");
    await search.fill("not found");
    await expect(card.getByText("No matching conversations.")).toBeVisible();
    await search.fill("");
    await card.getByRole("combobox").selectOption("design");
    await expect(rows).toHaveCount(2);
    await search.press("Escape");
    await expect(
      card.getByRole("button", { name: "Search conversations" }),
    ).toBeFocused();
    await expect(card).not.toContainText("Support two delivery addresses");
    const filter = page.getByRole("combobox", {
      name: "Filter Today by project",
    });
    await filter.selectOption("research");
    await expect(rows).toHaveCount(2);
    await expect(card).not.toContainText("Shop");
    await filter.selectOption("");
    await expect(rows).toHaveCount(4);
    await expect(card).toHaveCount(1);
    await filter.selectOption("shop");
    await expect(rows).toHaveCount(3);
    await expect(card.getByRole("link", { name: /Shop #19/ })).toBeVisible();
    await expect(
      page.getByRole("region", { name: "My work", exact: true }),
    ).not.toContainText("Shop #19");
    await rows.first().press("Enter");
    await expect(page).toHaveURL(
      /shop\/work\?.*work=work_owner.*view=conversation/,
    );
  });
}

test("new agent and design chats use the project chosen on Today", async ({
  page,
}) => {
  const { card } = await conversations(page);
  const open = card.getByRole("button", { name: "New chat" });
  await open.press("Enter");
  const dialog = page.getByRole("dialog", { name: "New chat" });
  await expect(
    dialog.getByRole("button", { name: "New design" }),
  ).toBeDisabled();
  await dialog
    .getByRole("combobox", { name: "Project" })
    .selectOption("research");
  await expect(
    dialog.getByRole("link", { name: "New agent chat" }),
  ).toHaveAttribute("href", /projects\/research\/work\?work=$/);
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  await page
    .getByRole("combobox", { name: "Filter Today by project" })
    .selectOption("shop");
  await open.click();
  await expect(dialog.getByRole("combobox")).toHaveCount(0);
  await expect(dialog).toContainText("Shop");
  await page.route("**/ui-api/projects/shop/design-room/threads", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    expect(route.request().postDataJSON()).toMatchObject({
      title: "",
      fork_revision: 0,
      id: expect.any(String),
    });
    return route.fulfill({ json: { id: "created", title: "New thread" } });
  });
  await dialog.getByRole("button", { name: "New design" }).click();
  await expect(page).toHaveURL(
    "/app/projects/shop/conversations?view=conversation&thread=created",
  );
});

import { test, expect, type Page } from "@playwright/test";
import { mockSession } from "./session";

async function setup(page: Page, enabled = true) {
  await mockSession(page, {
    id: "user_a",
    name: "Alice",
    email: "alice@example.com",
  });
  const items = [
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
}

test("Today preserves personal order and links to the source", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/app/");
  await page.getByRole("link", { name: "Today", exact: true }).click();
  const list = page.getByRole("list", { name: "My actions" });
  const rows = list.getByRole("listitem");
  await expect(rows).toHaveCount(3);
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
  await rows.first().locator("summary").click();
  await expect(list.getByRole("link", { name: "Open review" })).toHaveAttribute(
    "href",
    /shop\/work\?.*work=work_one.*view=review/,
  );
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
  await expect(page.getByText("Today is unavailable.")).toBeVisible();
  await expect(page.getByRole("list", { name: "My actions" })).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Open Projects" }),
  ).toHaveAttribute("href", "/app/");
});

test("no Today link when disabled", async ({ page }) => {
  await setup(page, false);
  await page.goto("/app/");
  await expect(
    page.getByRole("heading", { name: "Projects", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Today", exact: true }),
  ).toHaveCount(0);
});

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

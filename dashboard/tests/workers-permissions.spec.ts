import { test, expect } from "@playwright/test";

test("restricted workers show one stable explanation while service health remains readable", async ({
  page,
}) => {
  let workerReads = 0,
    profileReads = 0;
  await page.clock.install();
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      json: {
        status: "authenticated",
        user: { id: "alice", name: "Alice", email: "alice@example.com" },
      },
    }),
  );
  await page.route("**/dashboard-api/v1/health", (route) =>
    route.fulfill({ json: { status: "healthy", version: "v0.6.3" } }),
  );
  let snapshotReads = 0;
  await page.route("**/dashboard-api/v1/snapshot", (route) => {
    snapshotReads++;
    return route.fulfill({
      json: {
        scope: "services",
        generated_at: "2026-11-17T10:00:00Z",
        services: {
          items: [
            {
              name: "Control plane",
              status: "healthy",
              reason_code: "PROCESS_READY",
              observed_at: "2026-11-17T10:00:00Z",
            },
          ],
        },
      },
    });
  });
  await page.route("**/ui-api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: {
          items: [
            { id: "A", name: "Product", created_at: "2026-11-17T10:00:00Z" },
          ],
        },
      });
    if (path === "/ui-api/workspaces") {
      workerReads++;
      return route.fulfill({
        status: 409,
        json: { code: "PROJECT_ISOLATED_WORKERS_REQUIRED" },
      });
    }
    if (path === "/ui-api/connection-profiles") profileReads++;
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/projects/A/workspaces");
  await expect(page.getByRole("alert")).toHaveCount(1);
  await expect(page.getByRole("alert")).toContainText(
    "shared worker across projects",
  );
  await expect(
    page.getByRole("button", { name: "Create worker", exact: true }),
  ).toBeDisabled();
  await page.clock.runFor(31000);
  expect(workerReads).toBe(1);
  expect(profileReads).toBe(0);
  await expect(page.getByRole("alert")).toHaveCount(1);
  await page
    .getByRole("alert")
    .getByRole("button", { name: "Try again", exact: true })
    .click();
  await expect.poll(() => workerReads).toBe(2);
  const globals = page.getByRole("navigation", {
    name: "Harbormaster navigation",
  });
  await expect(globals.getByRole("link")).toHaveCount(2);
  await expect(
    globals.getByRole("link", { name: "Connections" }),
  ).toBeVisible();
  const health = page.getByRole("group", { name: "Platform health" });
  await expect(health).toContainText("Healthy");
  await health.hover();
  await expect(page.getByRole("tooltip")).toHaveText("Platform version v0.6.3");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await health.focus();
  await expect(page.getByRole("tooltip")).toHaveText("Platform version v0.6.3");
  for (const path of [
    "/platform",
    "/workers",
    "/infrastructure",
    "/platform-services",
    "/connection-profiles",
    "/projects/A/overview",
  ]) {
    await page.goto("/app" + path);
    await expect(
      page.getByRole("heading", { name: "Platform access required" }),
    ).toBeVisible();
    await expect(
      page.getByRole("tablist", { name: "Platform sections" }),
    ).toHaveCount(0);
  }
  expect(snapshotReads).toBe(0);
  expect(workerReads).toBe(2);
  expect(profileReads).toBe(0);
});

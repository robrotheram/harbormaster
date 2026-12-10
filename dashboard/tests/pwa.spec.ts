import { expect, test } from "@playwright/test";

test("Harbormaster installs from a deep link with standalone launch and home-screen icons", async ({
  page,
  context,
}) => {
  await page.goto("/app/help");
  const browser = await context.newCDPSession(page);
  expect(
    (await browser.send("Page.getInstallabilityErrors")).installabilityErrors,
  ).toEqual([]);
  const manifest = await browser.send("Page.getAppManifest");
  expect(manifest.errors).toEqual([]);
  expect(new URL(manifest.url).pathname).toBe("/app/manifest.webmanifest");
  const app = JSON.parse(manifest.data!);
  expect(app.name).toBe("Harbormaster");
  expect(app.display).toBe("standalone");
  for (const path of [app.id, app.start_url, app.scope]) {
    expect(new URL(path, manifest.url).pathname).toBe("/app/");
  }
  const touchIcon = await page
    .locator('link[rel="apple-touch-icon"]')
    .getAttribute("href");
  const icons = [...app.icons, { src: touchIcon, sizes: "180x180" }];
  expect(icons.map((icon) => icon.sizes)).toEqual(
    expect.arrayContaining(["192x192", "512x512"]),
  );
  for (const icon of icons) {
    const size = await page.evaluate(async (src) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return `${image.naturalWidth}x${image.naturalHeight}`;
    }, new URL(icon.src, manifest.url).href);
    expect(size).toBe(icon.sizes);
  }
});

test("offline launches can retry the same route without replaying private responses", async ({
  page,
  context,
}) => {
  const path = "/app/help?section=workers";
  await page.goto(path);
  const scope = await page.evaluate(
    async () => (await navigator.serviceWorker.ready).scope,
  );
  expect(new URL(scope).pathname).toBe("/app/");
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);

  const sessionPath = "/auth/session";
  expect(
    await page.evaluate(async (url) => (await fetch(url)).json(), sessionPath),
  ).toEqual({ status: "local" });
  await context.setOffline(true);
  expect(
    await page.evaluate(async (url) => {
      try {
        await fetch(url);
        return true;
      } catch {
        return false;
      }
    }, sessionPath),
  ).toBe(false);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Harbormaster is offline" }),
  ).toBeVisible();

  await context.setOffline(false);
  await page.getByRole("link", { name: "Try again" }).click();
  await expect(page).toHaveURL(new URL(path, scope).href);
  await expect(
    page.getByRole("heading", { name: "Getting started", exact: true }),
  ).toBeVisible();
});

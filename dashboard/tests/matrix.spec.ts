import { test, expect, type Page } from "@playwright/test";
import { mockSession } from "./session";

async function setup(page: Page, admin = false, enabled = true) {
  const user = { id: "user_a", name: "Alice", email: "alice@example.org" };
  await mockSession(page, user);
  if (admin)
    await page.route("**/auth/session", (route) =>
      route.fulfill({
        json: { status: "authenticated", user, platform_admin: true },
      }),
    );
  await page.route("**/ui-api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: { items: [], today_enabled: true, matrix_enabled: enabled },
      });
    if (path === "/ui-api/today")
      return route.fulfill({ json: { items: [], revision: 0 } });
    return route.fulfill({ json: { items: [] } });
  });
}

test("Today has no Matrix controls and disabled deployments hide the tab", async ({
  page,
}) => {
  await setup(page, true);
  await page.goto("/app/today");
  await expect(page.getByText("No actions need your attention.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Matrix" })).toHaveCount(0);
  await page.route("**/ui-api/projects", (route) =>
    route.fulfill({ json: { items: [], today_enabled: true } }),
  );
  await page.goto("/app/connections?tab=matrix");
  await expect(
    page.getByRole("tab", { name: "Agent subscriptions" }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tab", { name: "Matrix" })).toHaveCount(0);
});

for (const width of [360, 1280]) {
  test(`Matrix linking and disconnection at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 760 });
    await setup(page);
    const id = "@alice:example.org";
    const bot = "@bot:example.org";
    let linked = false;
    await page.route("**/ui-api/today/matrix", (route) => {
      const req = route.request();
      expect(req.method()).toBe("POST");
      const data = req.postDataJSON();
      if (data.action === "link") {
        expect(data.sender).toBe(id);
        return route.fulfill({ json: { code: "ABCDEFGHIJKLMNOPQRSTUVWXYZ" } });
      }
      if (data.action === "unlink") linked = false;
      return route.fulfill({ json: { bot, sender: linked ? id : "" } });
    });
    await page.goto("/app/connections");
    await page.getByRole("tab", { name: "Matrix" }).press("Enter");
    await expect(page).toHaveURL(/connections\?tab=matrix/);
    const panel = page.getByRole("tabpanel", { name: "Matrix" });
    await expect(panel.getByLabel("Device access token")).toHaveCount(0);
    await expect(panel).toContainText(bot);
    await panel.getByText("Start a new chat or use a code").click();
    await panel.getByLabel("Your Matrix ID").fill(id);
    await panel.getByRole("button", { name: "Get link code" }).click();
    await expect(panel).toContainText("!link ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    await expect(
      panel.getByRole("button", { name: "Copy link command" }),
    ).toBeVisible();
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    linked = true;
    await expect(panel.getByText(/Connected to/)).toBeVisible({
      timeout: 7000,
    });
    await panel.getByRole("button", { name: "Disconnect Matrix" }).click();
    await expect(panel.getByText(/What tasks do we need to do/)).toBeVisible();
    await page.getByRole("tab", { name: "Repositories" }).click();
    await expect(panel).toBeHidden();
  });
}

for (const width of [360, 1280]) {
  test(`operator configures Matrix without revealing saved token at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 740 });
    await setup(page, true);
    const bot = "@bot:example.org";
    const homeserver = "https://hs.example.org";
    let revision = 0;
    await page.route("**/ui-api/today/matrix", (route) =>
      route.fulfill({ json: { bot, sender: "" } }),
    );
    await page.route("**/ui-api/today/matrix/settings", (route) => {
      const req = route.request().postDataJSON();
      if (req.action === "save") {
        expect(req).toEqual({
          action: "save",
          revision: 0,
          token: "example-device",
          bot,
          homeserver,
        });
        revision = 1;
      }
      if (req.action === "remove") {
        expect(req.revision).toBe(1);
        revision = 2;
      }
      return route.fulfill({
        json:
          revision === 1
            ? { revision, bot, homeserver, status: "connected" }
            : { revision, bot: "", homeserver: "", status: "unconfigured" },
      });
    });
    await page.goto("/app/connections?tab=matrix");
    await expect(page.getByRole("tab", { name: "Matrix" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const panel = page.getByRole("tabpanel", { name: "Matrix" });
    await panel.getByLabel("Homeserver URL").fill(homeserver);
    await panel.getByLabel("Bot Matrix ID").fill(bot);
    const token = panel.getByLabel("Device access token");
    await expect(token).toHaveAttribute("type", "password");
    expect((await token.boundingBox())!.width).toBeGreaterThan(
      (await panel.boundingBox())!.width - 5,
    );
    await token.fill("example-device");
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await panel.getByRole("button", { name: "Connect bot" }).click();
    await expect(panel.getByText("Encrypted sync connected")).toBeVisible();
    await expect(panel.getByText(/What tasks do we need to do/)).toBeVisible();
    await panel.getByRole("button", { name: "Edit bot" }).click();
    await expect(token).toHaveValue("");
    await expect(panel.getByLabel("Homeserver URL")).toHaveValue(homeserver);
    await panel.getByRole("button", { name: "Cancel" }).click();
    await panel.getByRole("button", { name: "Remove bot" }).click();
    await expect(
      panel.getByText(/disconnect all linked accounts/),
    ).toBeVisible();
    await panel.getByRole("button", { name: "Remove bot" }).click();
    await expect(
      panel.getByRole("button", { name: "Connect bot" }),
    ).toBeVisible();
  });
}

for (const width of [360, 1280]) {
  test(`operator signs in with Matrix to replace an encrypted device at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 740 });
    await setup(page, true);
    const bot = "@bot:example.org";
    const homeserver = "https://matrix.example.org";
    let exchanges = 0;
    await page.route("**/ui-api/today/matrix/settings", (route) => {
      const req = route.request().postDataJSON();
      if (req.action === "login") {
        expect(req).toEqual({
          action: "login",
          revision: 4,
          bot,
          homeserver,
          token: "one-use",
        });
        exchanges++;
      }
      return route.fulfill({
        json: {
          bot,
          homeserver,
          revision: 4 + exchanges,
          status: exchanges ? "connected" : "encryption",
        },
      });
    });
    await page.route("**/ui-api/today/matrix", (route) =>
      route.fulfill({ json: { bot } }),
    );
    await page.route(
      homeserver + "/_matrix/client/v3/login/sso/redirect**",
      (route) => {
        const target = new URL(route.request().url());
        const callback = new URL(target.searchParams.get("redirectUrl")!);
        expect(callback.searchParams.get("matrixState")).toBeTruthy();
        expect(callback.pathname).toBe("/app/connections");
        callback.searchParams.set("loginToken", "one-use");
        return route.fulfill({
          status: 303,
          headers: { location: callback.href },
        });
      },
    );
    await page.goto(
      "/app/connections?tab=matrix&matrixState=invalid&loginToken=forged",
    );
    await expect(page.getByRole("alert")).toContainText("expired");
    expect(exchanges).toBe(0);
    const panel = page.getByRole("tabpanel", { name: "Matrix" });
    await expect(panel).toContainText("separate device");
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await panel
      .getByRole("button", { name: "Sign in with Matrix" })
      .press("Enter");
    await expect(panel.getByText("Encrypted sync connected")).toBeVisible();
    await expect(page).toHaveURL(/connections\?tab=matrix$/);
    expect(
      await page.evaluate(() => sessionStorage.getItem("matrix-sign-in")),
    ).toBeNull();
    await page.reload();
    await expect(panel.getByText("Encrypted sync connected")).toBeVisible();
    expect(exchanges).toBe(1);
  });
}

for (const width of [360, 1280]) {
  test(`a Matrix question only connects after explicit approval at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 780 });
    await setup(page, width === 1280);
    const actions: string[] = [];
    await page.route("**/ui-api/today/matrix", (route) => {
      const req = route.request().postDataJSON();
      expect(req.claim).toBe("test-claim");
      actions.push(req.action);
      return route.fulfill({
        json: { sender: "@alice:example.org", bot: "@bot:example.org" },
      });
    });
    await page.goto("/app/connections?tab=matrix#matrix-connect=test-claim");
    const panel = page.getByRole("tabpanel", { name: "Matrix" });
    await expect(panel).toContainText("@alice:example.org");
    await expect(page).toHaveURL(/connections\?tab=matrix$/);
    expect(actions).toEqual(["preview"]);
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await panel
      .getByRole("button", { name: "Connect this chat" })
      .press("Enter");
    await expect(panel).toContainText("Return to Matrix");
    expect(actions).toEqual(["preview", "approve"]);
  });
}

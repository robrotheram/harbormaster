import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";

const hosts = [
  "preview-review.localhost",
  "ws-0123456789abcdef0123456789abcdef.localhost",
];
const url = (host: string, path = "/connect") => `http://${host}:5191${path}`;

type FixtureResponse = {
  status: number;
  headers: Record<string, string>;
  body: string;
};
test.describe.configure({ mode: "default" });
let responses: Record<string, FixtureResponse>;
test.beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), "connection-pages-"));
  const path = join(dir, "responses.json");
  try {
    execFileSync(
      "go",
      [
        "test",
        "../internal/dashboard",
        "-count=1",
        "-run",
        "^TestConnectionPageResponses$",
      ],
      { env: { ...process.env, TEST_CONNECTION_PAGE_RESPONSES: path } },
    );
    responses = JSON.parse(readFileSync(path, "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test.beforeEach(async ({ page }) => {
  await page.route("http://*.localhost:5191/**", async (route) => {
    const req = route.request(),
      location = new URL(req.url());
    if (req.method() === "POST")
      return route.fulfill({
        status: 403,
        json: { code: "CONNECTION_EXPIRED" },
      });
    const key =
      location.pathname === "/connect.js"
        ? "script"
        : location.pathname === "/_workbench/connection.css"
          ? "style"
          : location.hostname === hosts[0]
            ? "preview"
            : "worker";
    return route.fulfill(responses[key]);
  });
});
test("missing links recover without a POST and fit both themes at desktop and phone widths", async ({
  page,
}) => {
  const posts: string[] = [],
    errors: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") posts.push(request.url());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  for (const host of hosts) {
    for (const width of [1440, 320]) {
      await page.setViewportSize({ width, height: 800 });
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        await page.goto(url(host));
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(
          /Open this (preview|worker) from/,
        );
        await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
        const link = page.getByRole("link");
        await expect(link).toHaveAttribute(
          "href",
          "http://localhost:5191/app/",
        );
        await expect(link).toHaveAttribute("rel", "noopener noreferrer");
        expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        await page.getByText("Support details", { exact: true }).click();
        await expect(page.locator("#support-code")).toHaveText(
          "OPEN_FROM_WORKBENCH",
        );
        const audit = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
          .analyze();
        expect(audit.violations).toEqual([]);
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "200%";
        });
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        await expect(link).toBeVisible();
      }
    }
  }
  expect(posts).toEqual([]);
  expect(errors).toEqual([]);
});

test("expired links clear the ticket and present a stable recovery code", async ({
  page,
}) => {
  for (const host of hosts) {
    await page.goto(url(host, "/connect#ticket=expired-review-ticket"));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "This connection link has expired",
    );
    await expect(page).toHaveURL(url(host));
    await expect(page.locator("body")).not.toContainText(
      "expired-review-ticket",
    );
    await page.getByText("Support details", { exact: true }).click();
    await expect(page.locator("#support-code")).toHaveText(
      "CONNECTION_EXPIRED",
    );
    await expect(page.locator("#http-status")).toHaveText("403");
  }
});

test("network and service failures explain recovery without replaying a one-use ticket", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  for (const mode of ["offline", "service", "unknown", "malformed"] as const) {
    let posts = 0;
    await page.route("**/connect", (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      posts++;
      if (mode === "offline") return route.abort("failed");
      return route.fulfill({
        status: 503,
        json:
          mode === "malformed"
            ? null
            : mode === "service"
              ? { code: "PREVIEW_UNAVAILABLE" }
              : {
                  code: "private-upstream-detail",
                  message: "secret-debug-body",
                },
      });
    });
    await page.goto(url(hosts[0], "/connect#ticket=test"));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      mode === "offline"
        ? "Connection interrupted"
        : mode === "service"
          ? "Preview unavailable"
          : "Connection unavailable",
    );
    await expect(page.locator("body")).not.toContainText(
      /secret-debug-body|private-upstream-detail/,
    );
    expect(posts).toBe(1);
    await page.unroute("**/connect");
  }
  expect(errors).toEqual([]);
});

test("a stalled connection has a bounded wait and actionable timeout", async ({
  page,
}) => {
  await page.clock.install();
  await page.route("**/connect", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await new Promise<void>((resolve) => {
      page.once("close", () => resolve());
    });
  });
  await page.goto(url(hosts[0], "/connect#ticket=slow"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Opening preview",
  );
  await page.clock.fastForward(20001);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "The connection is taking too long",
  );
  await page.getByText("Support details", { exact: true }).click();
  await expect(page.locator("#support-code")).toHaveText("CONNECTION_TIMEOUT");
});

test("embedded recovery preserves the editor focus and uses the parent preview controls", async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/connect", async (route) => {
    if (route.request().method() !== "POST")
      return route.fulfill(responses.embedded);
    await held;
    await route.fulfill({ status: 403, json: { code: "CONNECTION_EXPIRED" } });
  });
  await page.route("http://127.0.0.1:5191/", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Editor</title>" }),
  );
  await page.goto("http://127.0.0.1:5191/");
  await page.setContent(
    `<textarea aria-label="Unsent draft"></textarea><iframe title="Application preview" sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-modals allow-pointer-lock" src="${url(hosts[0], "/connect#ticket=embedded")}"></iframe>`,
  );
  const draft = page.getByRole("textbox", { name: "Unsent draft" });
  await draft.fill("Keep this message while the preview reconnects");
  release();
  const frame = page.frameLocator("iframe");
  await expect(frame.getByRole("heading", { level: 1 })).toHaveText(
    "This connection link has expired",
  );
  await expect(frame.getByRole("link")).toHaveCount(0);
  await expect(
    frame.getByText(/Use Reload preview above this panel/),
  ).toBeVisible();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue(
    "Keep this message while the preview reconnects",
  );
});

test("a fresh ticket in the same document redirects after a successful exchange", async ({
  page,
}) => {
  await page.route("**/connect", (route) => {
    const req = route.request();
    if (req.method() === "POST" && req.postDataJSON().ticket === "fresh")
      return route.fulfill({ status: 200, json: {} });
    return route.fallback();
  });
  await page.route(url(hosts[1], "/"), (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Worker</h1>" }),
  );
  await page.goto(url(hosts[1], "/connect#ticket=expired"));
  await expect(page.locator("#support-code")).toHaveText("CONNECTION_EXPIRED");
  await page.goto(url(hosts[1], "/connect#ticket=fresh"));
  await expect(page).toHaveURL(url(hosts[1], "/"));
});

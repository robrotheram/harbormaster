import { test, expect, type Page } from "@playwright/test";
import { checkAccessibility } from "./accessibility";

const workerName = "Development agent " + "x".repeat(80);
async function fixture(page: Page) {
  const timestamp = "2026-11-11T12:00:00Z";
  const project = {
    id: "audit",
    name: "Orchestration development " + "x".repeat(80),
    created_at: timestamp,
  };
  const worker = {
    id: "ws_audit",
    project_id: project.id,
    name: workerName,
    agent_kind: "codex",
    state: "READY",
    ready: true,
    active_runs: 0,
    background_jobs: 0,
    runtime_type: "firecracker",
    isolation_status: "unverified",
    network_status: "unverified",
    cpu_limit: 1,
    memory_limit_bytes: 1073741824,
    created_at: timestamp,
    updated_at: timestamp,
  };
  await page.route("**/dashboard-api/**", (route) =>
    route.fulfill({
      json: {
        generated_at: timestamp,
        usage: {
          running_workspaces: 1,
          running_worker_soft_limit: 4,
          cpu_quota: 4,
          memory_quota_bytes: 4294967296,
          cpu_allocated: 1,
          memory_allocated_bytes: 1073741824,
        },
        services: {
          items: [
            {
              name: "Control plane",
              status: "healthy",
              reason_code: "available",
            },
          ],
        },
      },
    }),
  );
  await page.route("**/ui-api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (
      path === "/ui-api/projects/audit/checkouts/main/repository" &&
      url.searchParams.get("view") === "graph"
    ) {
      expect(route.request().method()).toBe("POST");
      return route.fulfill({ json: { commits: [] } });
    }
    expect(route.request().method()).toBe("GET");
    const responses: Record<string, unknown> = {
      "/ui-api/projects": { items: [project] },
      "/ui-api/projects/audit/members": {
        can_manage: true,
        items: [
          {
            role: "admin",
            email: "project.administrator@example.org",
            status: "active",
          },
        ],
      },
      "/ui-api/worker-limit": { running: 1, soft_limit: 4 },
      "/ui-api/projects/audit/worker-limit": { running: 1, soft_limit: 1 },
      "/ui-api/projects/audit/checkouts/main/files": { paths: ["README.md"] },
      "/ui-api/workspaces": { items: [worker] },
      "/ui-api/work-items": { items: [] },
      "/ui-api/connection-profiles": {
        items: [
          {
            id: "approved",
            name: "Development allowlist " + "x".repeat(80),
            description: "Approved destinations for development work.",
            revision: 1,
            policy: {
              mode: "allowlist",
              destinations: ["github.com:443", "registry.npmjs.org:443"],
            },
            updated_at: timestamp,
          },
        ],
      },
    };
    await route.fulfill({ json: responses[path] || { items: [] } });
  });
}

const pages = [
  ["today", "/app/", "Home"],
  ["projects", "/app/projects", "Projects"],
  ["members", "/app/projects/audit/settings?tab=members", "Project settings"],
  ["infrastructure", "/app/platform", "Platform"],
  ["services", "/app/platform?tab=services", "Platform"],
  ["network-profiles", "/app/platform?tab=network-profiles", "Platform"],
  ["connections", "/app/connections", "Connections"],
  ["help", "/app/help", "Getting started"],
  ["repositories", "/app/repositories", "Connections"],
  [
    "worker-detail",
    "/app/projects/audit/workspaces/ws_audit?panel=settings",
    workerName,
  ],
  ...[
    ["board", "Overview"],
    ["build", "Workspaces"],
    ["conversations", "Conversations"],
    ["work", "Project work"],
    ["files", "Project files"],
    ["datasets", "Datasets"],
    ["workspaces", "Agents"],
    ["settings", "Project settings"],
  ].map(([key, title]) => [key, `/app/projects/audit/${key}`, title]),
];

for (const [key, path, title] of pages) {
  test(`${key} has a descriptive title, accessible controls and responsive layout`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await fixture(page);
    for (const width of [1440, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(path);
      await expect(
        page.getByRole("heading", { name: title, exact: true, level: 1 }),
      ).toBeVisible();
      await expect(page).toHaveTitle(`${title} · Harbormaster`);
      await expect(page.locator("main [data-slot=skeleton]")).toHaveCount(0);
      await expect(
        page.locator("main").getByText(/^(Loading|Retrieving).*…$/),
      ).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready);
      const overflow = await page.evaluate(() => ({
        width: innerWidth,
        document: document.documentElement.scrollWidth,
      }));
      expect(overflow.document, `${title} at ${width}px`).toBeLessThanOrEqual(
        overflow.width,
      );
      await expect(page.locator("main h1")).toHaveCount(1);
      await expect(
        page.locator(
          'main :is(input, select, textarea, [role="checkbox"]):visible:not([data-slot])',
        ),
      ).toHaveCount(0);
      if (key === "work" || key === "files") {
        const main = page.locator("main");
        await expect(main).toHaveCSS("padding", "0px");
        const pane = main.locator(
          key === "work" ? ".work-page" : ".project-files-page",
        );
        await expect(pane).toBeInViewport();
        expect((await pane.boundingBox())!.width).toBe(
          (await main.boundingBox())!.width,
        );
      } else {
        const heading = page.locator("main h1");
        await expect(heading).toHaveCSS("font-family", /Geist Variable/);
        await expect(heading).toHaveCSS("font-size", "22px");
        if (!["worker-detail", "build", "conversations"].includes(key)) {
          const gutter = width === 1440 ? 24 : 16;
          expect((await heading.boundingBox())!.x).toBe(
            (await page.locator("main").boundingBox())!.x + gutter,
          );
        }
      }
      for (const theme of ["dark", "light"]) {
        const toggle = page.getByRole("button", {
          name: `Switch to ${theme} theme`,
          exact: true,
        });
        if (await toggle.count()) await toggle.click();
        await checkAccessibility(
          page,
          `${title} at ${width}px in ${theme} theme`,
        );
      }
      // The thread list suite checks its toolbar controls together.
      const searches = page.locator(
        'main input[aria-label^="Search"]:not([aria-label="Search threads"]):visible',
      );
      for (const input of await searches.all())
        expect((await input.boundingBox())!.height).toBe(32);
      if (key === "board") {
        if (width === 320)
          await page
            .getByRole("button", { name: "Filters", exact: true })
            .click();
        const assignee = await page.getByLabel("Filter by owner").boundingBox();
        expect(assignee!.height).toBe(width === 320 ? 40 : 32);
        expect(assignee!.width).toBeGreaterThanOrEqual(
          width === 320 ? 120 : 144,
        );
      }
      if (key === "infrastructure") {
        const controls = page.locator(
          ".infra-filters input, .infra-filters select",
        );
        const boxes = await controls.evaluateAll((items) =>
          items.map((e) => ({
            height: e.getBoundingClientRect().height,
            y: e.getBoundingClientRect().y,
          })),
        );
        expect(boxes.every((box) => box.height === 32)).toBe(true);
        if (width === 1440)
          expect(new Set(boxes.map((box) => box.y)).size).toBe(1);
        const table = await page.locator(".infra-table").boundingBox();
        const name = await page
          .getByRole("link", { name: workerName, exact: true })
          .boundingBox();
        expect(name!.x - table!.x).toBeGreaterThanOrEqual(20);
      }
      await checkReflow(page, title, width);
    }
    expect(errors).toEqual([]);
  });
}

test("project settings buttons match their field heights", async ({ page }) => {
  await fixture(page);
  await page.goto("/app/projects/audit/settings");
  await expect(page.getByRole("button", { name: "Save rating" })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [role, label, action] of [
      ["textbox", "Project name", "Save name"],
      ["combobox", "Minimum rating", "Save rating"],
    ] as const) {
      const field = await page
        .getByRole(role, { name: label, exact: true })
        .boundingBox();
      const button = await page
        .getByRole("button", { name: action })
        .boundingBox();
      expect(button!.height, action).toBe(field!.height);
      if (width === 1440) expect(button!.y, action).toBe(field!.y);
    }
  }
});

async function checkReflow(page: Page, title: string, width: number) {
  const spacing = await page.addStyleTag({
    content:
      "* { line-height: 1.5 !important; letter-spacing: .12em !important; word-spacing: .16em !important; } p { margin-bottom: 2em !important; }",
  });
  const dimensions = await page.evaluate(() => ({
    viewport: innerWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect
    .soft(dimensions.document, `${title} text spacing at ${width}px`)
    .toBeLessThanOrEqual(dimensions.viewport);
  await spacing.evaluate((style) => style.parentNode?.removeChild(style));

  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  await page.evaluate(() => document.fonts.ready);
  expect
    .soft(
      await page.evaluate(() => document.documentElement.scrollWidth),
      `${title} enlarged base text at ${width}px`,
    )
    .toBeLessThanOrEqual(width);
}

test("keyboard navigation moves to new content and skip links focus main", async ({
  page,
}) => {
  await fixture(page);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/app/projects");
    await expect(
      page.getByRole("heading", { name: "Projects", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("link", { name: "Skip to content" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("main")).toBeFocused();
    await page.getByRole("link", { name: "Docs", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { name: "Getting started", exact: true }),
    ).toBeFocused();
    if (width < 1024) {
      await page.getByRole("button", { name: "Open navigation" }).focus();
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("dialog", { name: "Harbormaster navigation" }),
      ).toBeVisible();
    }
    await page
      .getByRole("navigation", { name: "Project navigation" })
      .getByRole("link", { name: "Agents", exact: true })
      .focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { name: "Agents", exact: true }),
    ).toBeFocused();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.goBack();
    await expect(
      page.getByRole("heading", { name: "Getting started", exact: true }),
    ).toBeFocused();
    await page.goBack();
    await expect(
      page.getByRole("heading", { name: "Projects", exact: true }),
    ).toBeFocused();
  }
});

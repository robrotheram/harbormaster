import { test, expect, type Page } from "@playwright/test";
const timestamp = "2026-11-11T14:32:00Z";
const projects = [
  { id: "atlas", name: "Atlas platform", created_at: timestamp },
  { id: "sdk", name: "Developer SDK", created_at: timestamp },
  { id: "docs", name: "Documentation", created_at: timestamp },
];
const worker = (
  id: string,
  project_id: string,
  name: string,
  runtime_type: string,
  agent_kind = "codex",
  state = "READY",
) => ({
  id,
  project_id,
  name,
  runtime_type,
  agent_kind,
  state,
  ready: state === "READY" || state === "BUSY",
  active_runs: state === "BUSY" ? 1 : 0,
  background_jobs: 0,
  cpu_limit: 2,
  memory_limit_bytes: 2147483648,
  cpu_cores: null,
  memory_bytes: null,
  isolation_status: "unverified",
  network_status: "unverified",
  created_at: timestamp,
  updated_at: timestamp,
});
const workers = [
  worker(
    "ws_atlas",
    "atlas",
    "atlas / implementation",
    "kata",
    "codex",
    "BUSY",
  ),
  worker("ws_review", "atlas", "atlas / review", "kata"),
  worker("ws_hermes", "atlas", "Hermes", "firecracker", "hermes"),
  worker("ws_sdk", "sdk", "sdk / implementation", "kata", "codex", "BUSY"),
  worker("ws_docs", "docs", "docs / maintenance", "docker", "codex", "STOPPED"),
];
const work = [
  {
    id: "work_api",
    specification_path: "specs/api-pagination.md",
    state: "running",
  },
  {
    id: "work_auth",
    specification_path: "specs/session-refresh.md",
    state: "awaiting_review",
  },
  {
    id: "work_tests",
    specification_path: "specs/integration-tests.md",
    state: "queued",
  },
  {
    id: "work_release",
    specification_path: "specs/release-workflow.md",
    state: "accepted",
  },
  {
    id: "work_access",
    specification_path: "specs/accessibility-audit.md",
    state: "draft",
  },
  {
    id: "work_retry",
    specification_path: "specs/webhook-retries.md",
    state: "failed",
  },
  {
    id: "work_schema",
    specification_path: "specs/schema-validation.md",
    state: "accepted",
  },
].map((w) => ({
  ...w,
  project_id: "atlas",
  workspace_id: "ws_atlas",
  specification_digest: "sha256:fixture",
  kind: "software",
  created_at: timestamp,
  updated_at: timestamp,
}));
async function fixture(page: Page, failedProject?: string) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/dashboard-api/v1/snapshot", (r) =>
    r.fulfill({
      json: {
        version: "v0.6.3",
        generated_at: timestamp,
        usage: {
          running_workspaces: 4,
          running_worker_soft_limit: 12,
          cpu_allocated: 8,
          memory_allocated_bytes: 8589934592,
        },
        services: {
          items: [
            {
              name: "controlplane",
              status: "healthy",
              reason_code: "available",
            },
            {
              name: "runtime-controller",
              status: "healthy",
              reason_code: "available",
            },
            {
              name: "inference-gateway",
              status: "healthy",
              reason_code: "available",
            },
            {
              name: "credential-broker",
              status: "degraded",
              reason_code: "upstream_unavailable",
            },
          ],
        },
      },
    }),
  );
  await page.route("**/dashboard-api/v1/health", (route) =>
    route.fulfill({ json: { status: "degraded" } }),
  );
  await page.route("**/ui-api/**", async (route) => {
    const url = new URL(route.request().url()),
      path = url.pathname,
      project = url.searchParams.get("project_id");
    let value: unknown = { items: [] };
    if (path === "/ui-api/projects") value = { items: projects };
    if (path.endsWith("/worker-limit"))
      value =
        path === "/ui-api/worker-limit"
          ? { running: 4, soft_limit: 12 }
          : { running: 1, soft_limit: 2 };
    if (path === "/ui-api/workspaces") {
      if (project === failedProject)
        return route.fulfill({ status: 503, json: { code: "UNAVAILABLE" } });
      value = { items: workers.filter((w) => w.project_id === project) };
    }
    if (path === "/ui-api/work-items")
      value = { items: project === "atlas" ? work : [] };
    if (path.endsWith("/hermes")) {
      const id = path.split("/")[3];
      value = {
        config: {
          project_id: id,
          provider: "openai-codex",
          model: "project-model",
          mode: "workspace",
          revision: 1,
          matrix: null,
          connection_profile_id: "",
          updated_at: null,
        },
        saved: id === "atlas",
        runtime_available: true,
        runtime_status: "available",
        matrix_available: false,
        workspace_id: id === "atlas" ? "ws_hermes" : undefined,
        workspace_ready: id === "atlas",
      };
    }
    await route.fulfill({ json: value });
  });
  return errors;
}

test("project factory filters work and clears project-specific UI when switching", async ({
  page,
}) => {
  const errors = await fixture(page);
  await page.goto("/app/projects/atlas/work");
  await expect(
    page.getByRole("button", { name: /^api-pagination\.md / }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Filter threads by status" }).click();
  await page
    .getByRole("menuitemradio", { name: "Needs review (1)", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: /^session-refresh\.md / }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^api-pagination\.md / }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Clear filters", exact: true })
    .click();
  await page.getByLabel("Search threads", { exact: true }).fill("schema");
  await expect(
    page.getByRole("button", {
      name: /^schema-validation\.md /,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^api-pagination\.md / }),
  ).toHaveCount(0);
  const agentsLink = page
    .getByRole("navigation", { name: "Project navigation" })
    .getByRole("link", { name: "Agents", exact: true });
  await expect(
    page
      .getByRole("complementary", { name: "Threads" })
      .getByRole("link", { name: "Agents", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Project assistant", exact: true }),
  ).toHaveCount(0);
  await agentsLink.click();
  await expect(
    page.getByRole("region", { name: "Project Agent" }),
  ).toBeVisible();
  await expect(page.getByRole("table", { name: "Workers" })).toBeVisible();
  await expect(page).toHaveURL(/projects\/atlas\/workspaces$/);
  await expect(agentsLink).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("heading", { name: "Agents", level: 1 }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Workers" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    page.getByRole("button", { name: "Work with Hermes" }),
  ).toHaveCount(0);
  await page.getByRole("tab", { name: "Hermes" }).click();
  await expect(page.getByRole("table", { name: "Workers" })).toHaveCount(0);
  await page
    .getByRole("button", { name: "Work with Hermes", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText(
    "Hermes in Atlas platform",
  );
  await page.keyboard.press("Escape");
  await page.goBack();
  await expect(page).toHaveURL(/projects\/atlas\/workspaces$/);
  await page.goBack();
  await expect(page).toHaveURL(/projects\/atlas\/work$/);
  await page
    .getByRole("button", {
      name: "Switch project: Atlas platform",
      exact: true,
    })
    .click();
  await page
    .getByRole("menuitem", { name: "Developer SDK", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "New thread" })).toBeVisible();
  await expect(page.getByLabel("Search threads", { exact: true })).toHaveValue(
    "",
  );
  await expect(
    page.getByRole("button", { name: "Work with Hermes", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText("specs/schema-validation.md", { exact: true }),
  ).toHaveCount(0);
  await agentsLink.click();
  await expect(page).toHaveURL(/projects\/sdk\/workspaces$/);
  await page.reload();
  await page.getByRole("tab", { name: "Hermes", exact: true }).click();
  await expect(page).toHaveURL(/projects\/sdk\/workspaces\?tab=hermes$/);
  await expect(
    page.getByRole("heading", { name: "Execution environments" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("tab", { name: "Agent", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Workers", exact: true }).click();
  await expect(page).toHaveURL(/projects\/sdk\/workspaces$/);
  await expect(
    page.getByRole("tab", { name: "Hermes", exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("opening Hermes setup from worker creation keeps the worker filter", async ({
  page,
}) => {
  await fixture(page);
  await page.goto("/app/projects/atlas/workspaces");
  const filter = page.getByRole("textbox", { name: "Search workers" });
  await filter.fill("implementation");
  await page.getByRole("button", { name: "Create worker" }).click();
  await page
    .getByRole("dialog")
    .getByRole("link", { name: "Configure Hermes for this project" })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Agent connection" }),
  ).toBeVisible();
  const model = page.getByRole("textbox", { name: "Model", exact: true });
  await model.fill("draft-model");
  await page.getByRole("tab", { name: "Workers" }).click();
  await expect(filter).toHaveValue("implementation");
  await page.getByRole("tab", { name: "Hermes" }).click();
  await expect(model).toHaveValue("draft-model");
});

test("global infrastructure reports actual runtimes and filters across projects", async ({
  page,
}) => {
  const errors = await fixture(page);
  await page.goto("/app/infrastructure");
  await expect(
    page.getByRole("link", { name: "atlas / implementation", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "sdk / implementation", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("cell", { name: "Kata Containers", exact: true }).first(),
  ).toBeVisible();
  await page.getByLabel("Filter workers by project").selectOption("sdk");
  await expect(
    page.getByRole("link", { name: "atlas / implementation", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "sdk / implementation", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Clear filters", exact: true })
    .click();
  await page.getByLabel("Filter workers by runtime").selectOption("docker");
  await expect(
    page.getByRole("link", { name: "docs / maintenance", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "sdk / implementation", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("link", { name: "docs / maintenance", exact: true })
    .click();
  await expect(page).toHaveURL(/projects\/docs\/workspaces\/ws_docs$/);
  await page
    .getByRole("navigation", { name: "Worker sections" })
    .getByRole("link", { name: "Settings" })
    .click();
  const details = page.getByRole("region", { name: "Runtime details" });
  await expect(details).toContainText("unverified");
  await expect(details).toContainText("Docker");
  expect(errors).toEqual([]);
});

test("failed project observations remain explicitly partial", async ({
  page,
}) => {
  await fixture(page, "sdk");
  await page.goto("/app/infrastructure");
  await expect(page.getByRole("alert")).toContainText(
    "Worker inventory unavailable for Developer SDK",
  );
  await expect(
    page.getByText("Partial inventory", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("cell", { name: "Kata Containers", exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "sdk / implementation", exact: true }),
  ).toHaveCount(0);
});

test("factory layout review at desktop and mobile widths", async ({ page }) => {
  const errors = await fixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [name, path, ready] of [
    ["projects", "/app/", "Projects"],
    ["project-work", "/app/projects/atlas/work", "Project work"],
    ["infrastructure", "/app/infrastructure", "Platform"],
    ["services", "/app/platform-services", "Platform"],
  ]) {
    await page.goto(path);
    await expect(
      page.getByRole("heading", { name: ready, exact: true }),
    ).toBeVisible();
    if (name === "project-work")
      await expect(
        page.getByRole("link", { name: "Agents", exact: true }),
      ).toBeVisible();
    if (name === "infrastructure")
      await expect(
        page
          .getByRole("cell", { name: "Kata Containers", exact: true })
          .first(),
      ).toBeVisible();
    if (name === "services")
      await expect(
        page.getByRole("heading", { name: "controlplane", exact: true }),
      ).toBeVisible();
    if (name === "projects")
      await expect(
        page.locator(".project-inventory-row").first(),
      ).toContainText("7 work items");
    await page.evaluate(() => document.fonts.ready);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator(".factory-body")).toHaveCSS(
      "padding-left",
      "0px",
    );
    const overflow = await page.evaluate(() =>
      [...document.querySelectorAll("body *")]
        .filter(
          (e) =>
            e.getBoundingClientRect().right > innerWidth &&
            getComputedStyle(e).position !== "fixed",
        )
        .map((e) => ({
          tag: e.tagName,
          class: e.className,
          width: e.getBoundingClientRect().width,
        }))
        .slice(0, 12),
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      JSON.stringify(overflow),
    ).toBe(true);
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  await page.getByRole("button", { name: "Switch to light theme" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page
    .getByRole("dialog")
    .getByRole("link", { name: "Workspace", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Project work", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const widths = [320, 768, 1024, 1280];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    if (width < 1200)
      await page
        .getByRole("button", { name: "Switch thread", exact: true })
        .click();
    await expect(
      page.getByRole("button", {
        name: /^api-pagination\.md /,
      }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      `Project work at ${width}px`,
    ).toBe(true);
    if (width < 1200) await page.keyboard.press("Escape");
  }
  await page.goto("/app/infrastructure");
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await expect(
      page.getByRole("cell", { name: "Kata Containers", exact: true }).first(),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      `Infrastructure at ${width}px`,
    ).toBe(true);
  }
  expect(errors).toEqual([]);
});

test("headers align in both sidebar states and services have a separate page", async ({
  page,
}) => {
  const errors = await fixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/app/projects/atlas/work");
  await expect(
    page.getByRole("heading", { name: "Project work", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Expand sidebar", exact: true })
    .click();
  for (const state of ["expanded", "collapsed"]) {
    if (state === "collapsed")
      await page
        .getByRole("button", { name: "Collapse sidebar", exact: true })
        .click();
    await expect(page.locator(".factory-sidebar")).toHaveCSS(
      "width",
      state === "collapsed" ? "64px" : "228px",
    );
    const brand = await page
      .locator(".factory-sidebar .factory-brand-row")
      .boundingBox();
    const header = await page.locator(".factory-header").boundingBox();
    const toggle = page.locator("#factory-sidebar .sidebar-collapse");
    await expect(toggle).toBeVisible();
    await expect(
      page
        .locator(".factory-header")
        .getByRole("button", { name: /Collapse sidebar|Expand sidebar/ }),
    ).toHaveCount(0);
    const toggleBounds = (await toggle.boundingBox())!;
    const railBounds = (await page.locator("#factory-sidebar").boundingBox())!;
    expect(toggleBounds.x).toBeGreaterThanOrEqual(railBounds.x);
    expect(toggleBounds.x + toggleBounds.width).toBeLessThanOrEqual(
      railBounds.x + railBounds.width,
    );
    expect(toggleBounds.y).toBeGreaterThanOrEqual(brand!.y);
    expect(toggleBounds.y + toggleBounds.height).toBeLessThanOrEqual(
      brand!.y + brand!.height,
    );
    await expect(
      page.locator("#factory-sidebar .rail-bottom .sidebar-collapse"),
    ).toHaveCount(0);
    await expect(
      page.getByLabel("Current project", { exact: true }),
    ).toHaveCount(0);
    expect(brand!.y + brand!.height).toBe(header!.y + header!.height);
  }
  await page.setViewportSize({ width: 1280, height: 600 });
  await expect(
    page.getByRole("button", { name: "Expand sidebar", exact: true }),
  ).toBeInViewport();
  await page
    .getByRole("button", { name: "Expand sidebar", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Collapse sidebar", exact: true }),
  ).toBeInViewport();
  await page
    .getByRole("button", { name: "Collapse sidebar", exact: true })
    .click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page
    .getByRole("navigation", { name: "Harbormaster navigation" })
    .getByRole("link", { name: "Platform", exact: true })
    .click();
  await expect(
    page.getByRole("link", { name: "atlas / implementation", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Execution architecture", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Platform services", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText("credential-broker", { exact: true }),
  ).toHaveCount(0);
  await page.getByRole("tab", { name: "Services", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/platform\?tab=services$/);
  await expect(
    page.getByRole("tabpanel", { name: "Services", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "credential-broker", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Harbormaster v0.6.3", { exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("tabpanel", { name: "Services" })
      .getByText("Degraded", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Expand sidebar", exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("button", { name: "Open navigation", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("link", { name: "Platform", exact: true })
    .click();
  await expect(
    page.getByRole("tabpanel", { name: "Workers", exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("project sections stay in the sidebar and threads belong only to Workspace", async ({
  page,
}) => {
  const errors = await fixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/app/projects/atlas/work");
  const sidebar = page.locator("#factory-sidebar");
  const projectNav = sidebar.getByRole("navigation", {
    name: "Project navigation",
  });
  await expect(
    projectNav.getByRole("link", { name: "Workspace", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  const initial = (await projectNav.boundingBox())!;
  await expect(page.locator(".project-tabs")).toHaveCount(0);
  await expect(page.locator(".conversation-thread-rail")).toBeVisible();
  for (const [label, heading] of [
    ["Agents", "Agents"],
    ["Settings", "Project settings"],
  ]) {
    await projectNav.getByRole("link", { name: label, exact: true }).click();
    await expect(
      page.getByRole("heading", { name: heading, exact: true }),
    ).toBeVisible();
    await expect(page.locator(".conversation-thread-rail")).toHaveCount(0);
    await expect(
      page.getByRole("button", {
        name: /Show threads|Hide threads|Switch thread/,
      }),
    ).toHaveCount(0);
    const current = (await projectNav.boundingBox())!;
    expect(current).toEqual(initial);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("button", { name: "Open navigation", exact: true })
    .click();
  const drawer = page.getByRole("dialog", {
    name: "Harbormaster navigation",
    exact: true,
  });
  await drawer
    .getByRole("navigation", { name: "Project navigation" })
    .getByRole("link", { name: "Agents", exact: true })
    .click();
  await expect(drawer).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Agents", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Open navigation", exact: true })
    .click();
  await drawer
    .getByRole("button", {
      name: "Switch project: Atlas platform",
      exact: true,
    })
    .click();
  await page
    .getByRole("menuitem", { name: "Developer SDK", exact: true })
    .click();
  await expect(page).toHaveURL(/projects\/sdk\/workspaces$/);
  await expect(drawer).toHaveCount(0);
  const openNavigation = page.getByRole("button", {
    name: "Open navigation",
    exact: true,
  });
  await expect(page.getByRole("tab", { name: "Hermes" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Agents", level: 1 }),
  ).toBeFocused();
  await expect(drawer).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await openNavigation.click();
  await drawer.getByRole("link", { name: "Workspace", exact: true }).click();
  await page
    .getByRole("button", { name: "Switch thread", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Threads", exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("project-first sidebar stays fixed on global pages and remembers the project", async ({
  page,
}) => {
  const errors = await fixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/app/projects/sdk/workspaces");
  const sidebar = page.locator("#factory-sidebar");
  const switcher = sidebar.getByRole("button", {
    name: "Switch project: Developer SDK",
    exact: true,
  });
  await expect(switcher).toBeVisible();
  const agentsLink = sidebar.getByRole("link", {
    name: "Agents",
  });
  await agentsLink.hover();
  const tooltip = page.getByRole("tooltip");
  await expect(
    page.getByRole("tooltip", { name: "Agents", exact: true }),
  ).toBeVisible();
  await switcher.hover();
  await expect(
    page.getByRole("tooltip", {
      name: "Switch project: Developer SDK",
      exact: true,
    }),
  ).toBeVisible();
  const platform = sidebar.getByRole("link", { name: "Platform" });
  await platform.hover();
  await expect(
    page.getByRole("tooltip", { name: "Platform", exact: true }),
  ).toBeVisible();
  await platform.click();
  await expect(page.getByRole("tabpanel", { name: "Workers" })).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(tooltip).toHaveCount(0);
  const measure = () =>
    sidebar
      .locator(
        ".project-switcher, .project-section-list, .project-global-links, .rail-bottom",
      )
      .evaluateAll((elements) =>
        elements.map((el) => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return { x, y, width, height };
        }),
      );
  await page
    .getByRole("button", { name: "Expand sidebar", exact: true })
    .click();
  await agentsLink.hover();
  await expect(tooltip).toHaveCount(0);
  for (const collapsed of [false, true]) {
    if (collapsed) {
      await page
        .getByRole("button", { name: "Collapse sidebar", exact: true })
        .click();
      await expect(sidebar).toHaveCSS("width", "64px");
    }
    await expect(sidebar).toHaveCSS("width", collapsed ? "64px" : "228px");
    const before = await measure();
    for (const label of ["Projects", "Connections", "Platform"]) {
      const link = sidebar
        .getByRole("navigation", { name: "Harbormaster navigation" })
        .getByRole("link", { name: label, exact: true });
      await link.click();
      await expect(
        page.getByRole("heading", { name: label, exact: true, level: 1 }),
      ).toBeVisible();
      await expect(link).toHaveClass(/is-active/);
      await expect(switcher).toBeVisible();
      expect(await measure()).toEqual(before);
      await expect(
        sidebar.locator('.project-section-list [aria-current="page"]'),
      ).toHaveCount(0);
      await expect(sidebar.locator("nav .is-active")).toHaveCount(1);
      await expect(
        sidebar.getByRole("link", { name: "Workspace", exact: true }),
      ).toHaveAttribute("href", /projects\/sdk\/work$/);
    }
    await page.reload();
    await expect(switcher).toBeVisible();
    expect(await measure()).toEqual(before);
    await sidebar.getByRole("link", { name: "Workspace", exact: true }).click();
    await expect(page).toHaveURL(/projects\/sdk\/work$/);
    await expect(
      page.getByRole("heading", { name: "Project work", exact: true }),
    ).toBeVisible();
    expect(await measure()).toEqual(before);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Open navigation" }).click();
  const drawer = page.getByRole("dialog", { name: "Harbormaster navigation" });
  await drawer
    .getByRole("navigation", { name: "Harbormaster navigation" })
    .getByRole("link", { name: "Platform", exact: true })
    .click();
  await expect(drawer).toHaveCount(0);
  await page.getByRole("button", { name: "Open navigation" }).click();
  await expect(
    drawer.getByRole("button", { name: "Switch project: Developer SDK" }),
  ).toBeVisible();
  await drawer.getByRole("link", { name: "Workspace", exact: true }).click();
  await expect(page).toHaveURL(/projects\/sdk\/work$/);
  expect(errors).toEqual([]);
});

test("sidebar recovers from a removed project and keeps its layout when none exist", async ({
  page,
}) => {
  await fixture(page);
  await page.addInitScript(() =>
    localStorage.setItem("workbench.last-project", "removed-project"),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/app/infrastructure");
  const sidebar = page.locator("#factory-sidebar");
  await expect(
    sidebar.getByRole("button", { name: "Switch project: Atlas platform" }),
  ).toBeVisible();
  await expect(sidebar.locator('a[href*="removed-project"]')).toHaveCount(0);
  await page.route("**/ui-api/projects", (route) =>
    route.fulfill({ json: { items: [] } }),
  );
  await page.reload();
  await expect(sidebar.locator(".project-section-list a")).toHaveCount(0);
  await sidebar.getByRole("link", { name: "Projects", exact: true }).click();
  await page.getByRole("button", { name: "New project", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("global links, platform tabs and header health are available on desktop and phones", async ({
  page,
}) => {
  const errors = await fixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/app/projects/atlas/work");
  const sidebar = page.locator("#factory-sidebar");
  const header = page.locator(".factory-header");
  const docs = header.getByRole("link", { name: "Docs", exact: true });
  const theme = header.getByRole("button", {
    name: "Switch to light theme",
    exact: true,
  });
  await expect(docs).toBeVisible();
  await expect(
    sidebar.getByRole("link", { name: /Docs|Getting started/ }),
  ).toHaveCount(0);
  await expect(sidebar.locator(".rail-health")).toHaveCount(0);
  const globalNav = sidebar.getByRole("navigation", {
    name: "Harbormaster navigation",
  });
  await expect(globalNav.getByRole("link")).toHaveText([
    "Projects",
    "Connections",
    "Platform",
  ]);
  const platform = globalNav.getByRole("link", { name: "Platform" });
  await platform.focus();
  await page.keyboard.press("Enter");
  const tabs = page.getByRole("tablist", { name: "Platform sections" });
  await expect(tabs.getByRole("tab")).toHaveText([
    "Workers",
    "Services",
    "Network profiles",
  ]);
  await expect(tabs.getByRole("tab", { name: "Workers" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    header.getByRole("group", { name: "Platform health" }),
  ).toContainText("Degraded");
  await tabs.getByRole("tab", { name: "Workers" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tabpanel", { name: "Services" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("tabpanel", { name: "Workers" })).toBeVisible();
  await docs.click();
  await expect(page).toHaveURL(/\/app\/help$/);
  await expect(
    page.getByRole("heading", { name: "Getting started", exact: true }),
  ).toBeVisible();
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(
      header.getByRole(width < 640 ? "button" : "group", {
        name: /^Platform health/,
      }),
    ).toBeInViewport();
    await expect(docs).toBeInViewport();
    await expect(theme).toBeInViewport();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  await theme.click();
  await expect(
    header.getByRole("button", { name: "Switch to dark theme" }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test.describe("phone tooltips", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 568 } });

  test("platform health details fit the screen and dismiss by touch", async ({
    page,
  }) => {
    await fixture(page);
    const version = "v1.0-" + "a".repeat(80);
    await page.route("**/dashboard-api/v1/health", (route) =>
      route.fulfill({ json: { status: "healthy", version } }),
    );
    await page.goto("/app/");
    const badge = page.getByRole("button", {
      name: "Platform health: Healthy",
    });
    const details = page.getByRole("dialog", { name: "Platform health" });
    await badge.tap();
    await expect(details).toHaveText(`Platform version ${version}`);
    await expect(details).toBeInViewport({ ratio: 1 });
    expect(
      await details.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await badge.tap();
    await expect(details).toBeHidden();
    await badge.tap();
    await page.getByRole("textbox", { name: "Search projects" }).tap();
    await expect(details).toBeHidden();
  });
});

test("health badge reports healthy and unknown observations without guessing", async ({
  page,
}) => {
  const errors = await fixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  let response: { status: number; json: unknown } = {
    status: 200,
    json: { status: "healthy" },
  };
  await page.route("**/dashboard-api/v1/health", (route) =>
    route.fulfill(response),
  );
  for (const [status, json, expected] of [
    [200, { status: "healthy" }, "Healthy"],
    [200, { status: "degraded" }, "Degraded"],
    [200, { status: "unknown" }, "Unknown"],
    [503, { code: "UNAVAILABLE" }, "Unavailable"],
  ] as const) {
    response = { status, json };
    await page.goto("/app/projects/atlas/work");
    await expect(
      page.getByRole("group", { name: "Platform health" }),
    ).toContainText(expected);
  }
  expect(errors).toEqual([]);
});

test("thread filter options stay readable in both themes and support keyboard selection", async ({
  page,
}) => {
  const errors = await fixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/app/projects/atlas/work");
  const filter = page.getByRole("button", { name: "Filter threads by status" });
  for (const theme of ["dark", "light"]) {
    if (theme === "light")
      await page.getByRole("button", { name: "Switch to light theme" }).click();
    await filter.click();
    const menu = page.locator(".thread-filter-options");
    await expect(menu).toBeVisible();
    const contrast = await menu.evaluate((element) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d")!;
      const luminance = (color: string) => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        const rgb = [...context.getImageData(0, 0, 1, 1).data]
          .slice(0, 3)
          .map((value) => {
            const s = value / 255;
            return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          });
        return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
      };
      const background = luminance(getComputedStyle(element).backgroundColor);
      return [...element.querySelectorAll('[role="menuitemradio"]')].map(
        (option) => {
          const foreground = luminance(getComputedStyle(option).color);
          return (
            (Math.max(background, foreground) + 0.05) /
            (Math.min(background, foreground) + 0.05)
          );
        },
      );
    });
    expect(Math.min(...contrast)).toBeGreaterThanOrEqual(4.5);
    await page.keyboard.press("Escape");
    await expect(filter).toBeFocused();
  }
  await filter.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("menuitemradio", { name: "All threads (7)", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(
    page.getByRole("menuitemradio", { name: "Planned (2)", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(filter).toContainText("Planned (2)");
  await expect(
    page.getByRole("button", { name: /^integration-tests\.md / }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^api-pagination\.md / }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /Show threads|Hide threads/ }),
  ).toHaveCount(0);
  expect(errors).toEqual([]);
});

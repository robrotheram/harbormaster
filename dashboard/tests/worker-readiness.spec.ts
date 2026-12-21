import { test, expect, type Page } from "@playwright/test";

async function fixture(
  page: Page,
  ready = false,
  image?: { current: string; target: string },
) {
  const worker = {
    id: "ws_readiness",
    worker_image: image,
    project_agent: false,
    auto_update_image: false,
    project_id: "factory",
    name: "Implementation worker",
    agent_kind: "codex",
    state: ready ? "READY" : "STOPPED",
    ready,
    active_runs: 0,
    background_jobs: 0,
    cpu_limit: 1,
    memory_limit_bytes: 1073741824,
    runtime_type: "firecracker",
    isolation_status: "unverified",
    network_status: "unverified",
    created_at: "2026-11-11T12:00:00Z",
    updated_at: "2026-11-11T12:00:00Z",
  };
  const state = {
    worker,
    canStart: false,
    failCheck: false,
    failStart: false,
    startPending: false,
    checks: 0,
    starts: [] as { idempotency_key: string }[],
  };
  await page.route("**/ui-api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: {
          items: [
            {
              id: "factory",
              name: "Factory project",
              created_at: worker.created_at,
            },
          ],
        },
      });
    if (path === "/ui-api/workspaces")
      return route.fulfill({ json: { items: [worker] } });
    if (path.endsWith("/start-readiness")) {
      state.checks++;
      if (state.failCheck)
        return route.fulfill({
          status: 503,
          json: { code: "RUNTIME_UNAVAILABLE" },
        });
      return route.fulfill({
        json: {
          workspace_id: worker.id,
          project_id: worker.project_id,
          checked_at: worker.created_at,
          can_start: state.canStart,
          checks: [
            {
              id: "runtime",
              label: "Runtime compatibility",
              status: state.canStart ? "passed" : "blocked",
              code: state.canStart
                ? undefined
                : "RUNTIME_CAPABILITIES_INCOMPATIBLE",
              message: state.canStart
                ? "The controller reports a supported capability format."
                : "The runtime controller uses an incompatible capability format. Update the host controller to match the control plane, then check again.",
            },
          ],
        },
      });
    }
    if (path.endsWith("/start")) {
      state.starts.push(route.request().postDataJSON());
      if (state.failStart)
        return route.fulfill({
          status: 503,
          json: { code: "RUNTIME_UNAVAILABLE" },
        });
      if (state.startPending) {
        worker.state = "STARTING";
        return route.fulfill({ status: 503, json: { code: "NOT_READY" } });
      }
      worker.state = "READY";
      worker.ready = true;
      return route.fulfill({ json: worker });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/projects/factory/workspaces");
  await expect(page.getByText(worker.name, { exact: true })).toBeVisible();
  return state;
}

test("a warm desktop keeps the worker running without claiming the agent is working", async ({
  page,
}) => {
  const { worker } = await fixture(page, true);
  worker.project_agent = true;
  worker.state = "BUSY";
  worker.background_jobs = 8;
  await page.reload();
  const row = page.locator('[data-workspace="ws_readiness"]');
  const agent = page.getByRole("region", { name: "Project Agent" });
  await expect(agent.getByText("Idle", { exact: true })).toBeVisible();
  await expect(
    row.getByText("Background activity", { exact: true }),
  ).toBeVisible();
  await expect(
    row.getByRole("button", { name: "Stop", exact: true }),
  ).toBeDisabled();
  worker.active_runs = 1;
  await page.reload();
  await expect(agent.getByText("Working", { exact: true })).toBeVisible();
  await expect(row.getByText("Busy", { exact: true })).toBeVisible();
  worker.active_runs = 0;
  worker.background_jobs = 0;
  worker.state = "READY";
  await page.reload();
  await expect(agent.getByText("Ready", { exact: true })).toBeVisible();
  await expect(
    row.getByRole("button", { name: "Stop", exact: true }),
  ).toBeEnabled();
});

test("a project member reviews a worker image update and controls future updates", async ({
  page,
}) => {
  const { worker } = await fixture(page, true, {
    current: "image@old",
    target: "image@new",
  });
  let updates = 0;
  await page.route("**/ui-api/workspaces/ws_readiness/update", (route) => {
    updates++;
    worker.worker_image!.current = worker.worker_image!.target;
    return route.fulfill({ json: worker });
  });
  await page.route(
    "**/ui-api/workspaces/ws_readiness/update-preference",
    (route) => {
      worker.auto_update_image = route.request().postDataJSON().enabled;
      return route.fulfill({ json: worker });
    },
  );
  await page.getByRole("link", { name: "Update available" }).click();
  await page.getByRole("button", { name: "Update worker" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("image@new");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(updates).toBe(0);
  await page.getByRole("button", { name: "Update worker" }).click();
  await dialog.getByRole("button", { name: "Update and restart" }).click();
  await expect(page.getByRole("button", { name: "Update worker" })).toHaveCount(
    0,
  );
  await page
    .getByRole("navigation", { name: "Worker sections" })
    .getByRole("link", { name: "Settings" })
    .click();
  const preference = page.getByRole("checkbox", {
    name: /update this worker/i,
  });
  await preference.click();
  await expect(preference).toBeChecked();
  expect(updates).toBe(1);
});

test("a failed stop appears below the worker and support details stay on the list", async ({
  page,
}) => {
  const { worker } = await fixture(page, true);
  await page.route("**/ui-api/workspaces/ws_readiness/stop", (route) =>
    route.fulfill({ status: 409, json: { code: "WORKSPACE_BUSY" } }),
  );
  const row = page.locator('[data-workspace="ws_readiness"]');
  const button = row.getByRole("button", { name: "Stop", exact: true });
  const height = (await row.boundingBox())!.height;
  await button.click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText(`Could not stop ${worker.name}`);
  expect(
    Math.abs((await row.boundingBox())!.height - height),
  ).toBeLessThanOrEqual(1);
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const bounds = (await alert.boundingBox())!;
    const workerBounds = (await row.boundingBox())!;
    expect(bounds.y).toBeGreaterThanOrEqual(
      workerBounds.y + workerBounds.height - 1,
    );
    expect(bounds.width).toBeGreaterThan(workerBounds.width * 0.8);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
  }
  await alert.getByText("Support details").click();
  await expect(alert).toContainText("WORKSPACE_BUSY");
  await expect(page).toHaveURL(/projects\/factory\/workspaces$/);
});

test("worker startup is read-only until checks pass and the user starts it", async ({
  page,
}) => {
  const state = await fixture(page);
  await expect(page.getByLabel("Current project", { exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByText("Unknown /", { exact: false })).toHaveCount(0);
  const list = page.getByRole("table", { name: "Workers", exact: true });
  const headerMark = await list
    .locator("thead")
    .getByRole("checkbox")
    .boundingBox();
  const rowMark = await list
    .locator("tbody")
    .getByRole("checkbox")
    .first()
    .boundingBox();
  expect(rowMark!.x).toBe(headerMark!.x);
  const action = page.getByRole("link", {
    name: /^Open worker /,
    exact: true,
  });
  await expect(action).toHaveAttribute(
    "href",
    "/app/projects/factory/workspaces/ws_readiness",
  );
  await action.click();
  await page
    .getByRole("button", { name: "Check & start", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Action needed before starting");
  await expect(dialog).toContainText("Update the host controller");
  await expect(
    dialog.getByRole("link", { name: "Platform services" }),
  ).toHaveAttribute("href", "/app/platform?tab=services");
  await expect(
    dialog.getByRole("button", { name: "Start worker", exact: true }),
  ).toBeDisabled();
  expect(state.starts).toHaveLength(0);
  state.canStart = true;
  await dialog
    .getByRole("button", { name: "Check again", exact: true })
    .click();
  await expect(dialog).toContainText("Startup checks passed");
  expect(state.starts).toHaveLength(0);
  await dialog
    .getByRole("button", { name: "Start worker", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Run task", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Stop worker", exact: true }),
  ).toBeEnabled();
  expect(state.starts).toHaveLength(1);
  expect(state.starts[0].idempotency_key).toBeTruthy();
});

test("a slow start follows worker readiness without another start or a reload", async ({
  page,
}) => {
  await page.clock.install();
  const state = await fixture(page);
  state.canStart = true;
  state.startPending = true;
  await page.getByRole("link", { name: /^Open worker / }).click();
  await page
    .getByRole("button", { name: "Check & start", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Startup checks passed");
  await dialog
    .getByRole("button", { name: "Start worker", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Starting…", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("region", { name: "Worker terminal" }),
  ).toHaveText("Waiting for the worker to become ready…");
  await expect(page.getByRole("alert")).toHaveCount(0);

  state.worker.state = "READY";
  state.worker.ready = true;
  await page.clock.fastForward(10000);
  await expect(
    page.getByRole("button", { name: "Stop worker", exact: true }),
  ).toBeEnabled();
  expect(state.starts).toHaveLength(1);
  expect(state.checks).toBe(1);
});

test("a submitted start survives navigation and both lists expose the correct action", async ({
  page,
}) => {
  const state = await fixture(page);
  state.canStart = true;
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/ui-api/workspaces/ws_readiness/start", async (route) => {
    await waiting;
    await route.fallback();
  });
  let stops = 0;
  await page.route("**/ui-api/workspaces/ws_readiness/stop", (route) => {
    stops++;
    state.worker.ready = false;
    state.worker.state = "STOPPED";
    return route.fulfill({ json: state.worker });
  });
  const row = page.locator('[data-workspace="ws_readiness"]');
  await row.getByRole("button", { name: "Start", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Start worker", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Starting…" })).toBeDisabled();
  await row.getByText("1 CPU", { exact: false }).click();
  await expect(page).toHaveURL(/workspaces\/ws_readiness$/);
  await expect(page.getByRole("button", { name: "Starting…" })).toBeDisabled();
  await page
    .getByRole("navigation", { name: "Project navigation" })
    .getByRole("link", { name: "Settings", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Project settings" }),
  ).toBeVisible();
  release();
  await expect.poll(() => state.starts.length).toBe(1);
  await page
    .getByRole("navigation", { name: "Harbormaster navigation" })
    .getByRole("link", { name: "Platform", exact: true })
    .click();
  await page
    .getByRole("row")
    .filter({ hasText: state.worker.name })
    .getByRole("button", { name: "Stop", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Start", exact: true }),
  ).toBeEnabled();
  expect(stops).toBe(1);
  await expect(page).toHaveURL(/\/app\/platform$/);
});

test("unavailable checks fail closed and failed starts can be retried safely", async ({
  page,
}) => {
  const state = await fixture(page);
  state.failCheck = true;
  await page.getByRole("link", { name: /^Open worker / }).click();
  await page
    .getByRole("button", { name: "Check & start", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Startup check unavailable");
  await expect(
    dialog.getByRole("button", { name: "Start worker", exact: true }),
  ).toBeDisabled();
  expect(state.starts).toHaveLength(0);
  state.failCheck = false;
  state.canStart = true;
  state.failStart = true;
  await dialog
    .getByRole("button", { name: "Check again", exact: true })
    .click();
  await expect(dialog).toContainText("Startup checks passed");
  await dialog
    .getByRole("button", { name: "Start worker", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("alert")).toContainText(
    "runtime could not complete",
  );
  state.failStart = false;
  await page
    .getByRole("button", { name: "Check & start", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Start worker", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(state.starts).toHaveLength(2);
  expect(state.starts[0].idempotency_key).toBe(state.starts[1].idempotency_key);
});

test("startup review fits mobile and cancellation never starts a worker", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 740 });
  const state = await fixture(page);
  await page.getByRole("link", { name: /^Open worker / }).click();
  await page
    .getByRole("button", { name: "Check & start", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Action needed before starting");
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.starts).toHaveLength(0);
});

test("worker terminal renders output, sends input, resizes, and closes its session", async ({
  page,
  context,
}) => {
  const state = await fixture(page);
  state.canStart = true;
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const exchanges: { input: string; cols: number; rows: number }[] = [];
  let closes = 0;
  let opened = 0;
  await page.route("**/assets/ghostty-vt-*.wasm", (route) => route.abort(), {
    times: 1,
  });
  await page.route(
    "**/ui-api/workspaces/ws_readiness/terminals**",
    async (route) => {
      const path = new URL(route.request().url()).pathname;
      const body = route.request().postDataJSON();
      expect(route.request().headers()["x-workbench-request"]).toBe("1");
      if (path.endsWith("/close")) {
        closes++;
        return route.fulfill({ json: { closed: true } });
      }
      if (path.endsWith("/exchange")) {
        exchanges.push(body);
        const output = body.offset
          ? ""
          : "\x1b[32mworker shell ready\x1b[0m\r\n<script>window.shellExecuted=true</script>\r\n$ ";
        return route.fulfill({
          json: {
            output: Buffer.from(output).toString("base64"),
            offset: 100,
            exited: false,
            truncated: !body.offset,
          },
        });
      }
      opened++;
      return route.fulfill({ status: 201, json: { id: body.id } });
    },
  );
  await page.getByRole("link", { name: /^Open worker / }).click();
  await page
    .getByRole("button", { name: "Check & start", exact: true })
    .click();
  await page.getByRole("button", { name: "Start worker", exact: true }).click();
  const workerHeading = page.locator("main h1");
  const headingLeft = (await workerHeading.boundingBox())!.x;
  const dialog = page.getByRole("region", { name: "Worker terminal" });
  await expect(dialog.getByRole("status")).toHaveText("Disconnected");
  expect(opened).toBe(0);
  await dialog.getByRole("button", { name: "New shell" }).click();
  await expect(dialog.getByRole("status")).toHaveText("Connected");
  const surface = dialog.locator('[contenteditable="true"]');
  await expect(surface).toBeFocused();
  await expect(surface).toHaveCSS("caret-color", "rgba(0, 0, 0, 0)");
  await expect(
    dialog.getByRole("button", { name: "Close terminal" }),
  ).toHaveCount(0);
  expect((await workerHeading.boundingBox())!.x).toBeCloseTo(headingLeft, 0);
  await expect.poll(() => exchanges.at(-1)?.input).toBe("");
  const canvas = dialog.locator("canvas");
  await expect(canvas).toBeVisible();
  const rowHeight = (await canvas.boundingBox())!.height / exchanges[0].rows;
  await expect(async () => {
    await canvas.dblclick({ position: { x: 12, y: rowHeight * 1.5 } });
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      "worker",
    );
  }).toPass();
  await page.keyboard.type("pwd");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+v");
  await expect(dialog).toBeVisible();
  await expect
    .poll(() => exchanges.map((e) => e.input).join(""))
    .toContain("pwd\r\x03\t\x1bworker");
  await expect.poll(() => exchanges.length).toBeGreaterThan(0);
  const initialCols = exchanges.at(-1)!.cols;
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => exchanges.at(-1)!.cols).toBeLessThan(initialCols);
  expect(
    await page.evaluate(
      () => (window as unknown as { shellExecuted?: boolean }).shellExecuted,
    ),
  ).toBeUndefined();
  await page
    .getByRole("navigation", { name: "Worker sections" })
    .getByRole("link", { name: "Settings", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => closes).toBeGreaterThan(0);
  expect(opened).toBe(1);
});

test("admins save independent project and global worker limits", async ({
  page,
}) => {
  await fixture(page);
  const limits: Record<string, number> = {
    "/ui-api/projects/factory/worker-limit": 2,
    "/ui-api/worker-limit": 4,
  };
  await page.route("**/ui-api/**worker-limit", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "POST")
      limits[path] = route.request().postDataJSON().soft_limit;
    return route.fulfill({ json: { soft_limit: limits[path], running: 2 } });
  });
  await page.goto("/app/projects/factory/settings");
  const project = page.getByRole("spinbutton", {
    name: "Project worker limit",
  });
  await expect(project).toHaveValue("2");
  await page
    .getByRole("button", { name: "About the project worker limit" })
    .click();
  await expect(page.getByRole("dialog")).toContainText("in this project");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText(/2 running or pending · At limit/)).toBeVisible();
  const save = page.getByRole("button", { name: "Save limit" });
  await project.fill("-1");
  await expect(save).toBeDisabled();
  await project.fill("0");
  await save.click();
  await expect(page.getByText(/Warnings off/)).toBeVisible();
  await page.goto("/app/platform");
  const global = page.getByRole("spinbutton", { name: "Global worker limit" });
  await expect(global).toHaveValue("4");
  await page
    .getByRole("button", { name: "About the global worker limit" })
    .click();
  await expect(page.getByRole("dialog")).toContainText("across all projects");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await global.fill("1");
  await save.click();
  await expect(
    page.getByText(/2 running or pending · Above limit/),
  ).toBeVisible();
  await page.goto("/app/projects/factory/settings");
  await expect(project).toHaveValue("0");
});

test("a worker limit warning does not block starting a worker", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.route("**/ui-api/workspaces/*/start-readiness", (route) =>
    route.fulfill({
      json: {
        workspace_id: state.worker.id,
        project_id: state.worker.project_id,
        can_start: true,
        checks: [
          {
            id: "project-limit",
            label: "Project worker limit",
            status: "warning",
            code: "PROJECT_WORKER_SOFT_LIMIT",
            message:
              "Starting this worker would bring this project to 3 workers, above its worker limit of 2.",
          },
        ],
      },
    }),
  );
  await page
    .locator('[data-workspace="ws_readiness"]')
    .getByRole("button", { name: "Start", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Ready to start with warnings");
  await expect(dialog).toContainText("above its worker limit of 2");
  await dialog
    .getByRole("button", { name: "Start worker", exact: true })
    .click();
  await expect.poll(() => state.starts.length).toBe(1);
});

test("a task terminal keeps its selected checkout through reconnects and links back to Review", async ({
  page,
}) => {
  const { worker } = await fixture(page, true);
  Object.assign(worker, { project_worktrees: true });
  const calls: string[] = [];
  await page.route("**/ui-api/workspaces/ws_readiness/terminals**", (route) => {
    const body = route.request().postDataJSON();
    expect(body.checkout).toBe("work_customer");
    const path = new URL(route.request().url()).pathname;
    calls.push(path.split("/").at(-1) ?? "");
    if (path.endsWith("/close"))
      return route.fulfill({ json: { closed: true } });
    if (path.endsWith("/exchange"))
      return route.fulfill({
        json: { output: "", offset: 0, exited: false, truncated: false },
      });
    return route.fulfill({ status: 201, json: { id: body.id } });
  });
  const url = "/app/projects/factory/workspaces/ws_readiness";
  await page.goto(url + "?checkout=work_customer");
  const shell = page.getByRole("region", { name: "Worker terminal" });
  await expect(shell).toContainText("/project/worktrees/work_customer");
  await expect(shell).toContainText("task/work_customer");
  await expect(
    shell.getByRole("link", { name: "Review changes" }),
  ).toHaveAttribute(
    "href",
    /work=work_customer.*view=review|view=review.*work=work_customer/,
  );
  await expect.poll(() => calls).toContain("exchange");
  const nav = page.getByRole("navigation", { name: "Worker sections" });
  await nav.getByRole("link", { name: "Settings" }).click();
  await expect.poll(() => calls).toContain("close");
  await nav.getByRole("link", { name: "Terminal" }).click();
  await expect(shell.getByRole("status")).toHaveText("Connected");
  await expect(page).toHaveURL(/checkout=work_customer/);
  expect(calls.filter((value) => value === "terminals")).toHaveLength(2);
  await page.goto(url + "?checkout=..%2Fmain");
  await expect(page.getByRole("alert")).toContainText(
    "checkout link is invalid",
  );
  await expect(shell).toHaveCount(0);
});

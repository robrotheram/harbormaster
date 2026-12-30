import { test, expect, type Page } from "@playwright/test";
import { checkAccessibility } from "./accessibility";

async function fixture(page: Page) {
  const workers = ["Stopped worker", "Source worker", "Destination worker"].map(
    (name, i) => ({
      id: `ws_${i}`,
      project_id: "audit",
      name,
      agent_kind: "codex",
      state: i ? "READY" : "STOPPED",
      ready: !!i,
      active_runs: 0,
      background_jobs: 0,
      runtime_type: "firecracker",
      cpu_limit: 1,
      memory_limit_bytes: 1073741824,
      ...(i === 1
        ? {
            connection_profile_ids: ["custom", "tools"],
            connection_profile_revisions: { custom: 2, tools: 2 },
            connections: {
              mode: "allowlist",
              destinations: ["tools.example.org:443"],
            },
          }
        : {
            connection_profile_id: "team",
            connection_profile_revision: 1,
            connections: { mode: "blocked", destinations: [] },
          }),
      idle_timeout_minutes: 60,
      idle_stop_at: "2026-11-28T23:16:00Z",
      created_at: "2026-11-14T12:00:00Z",
      updated_at: "2026-11-14T12:00:00Z",
    }),
  );
  const state = {
    profileError: false,
    writes: [] as { path: string; body: Record<string, unknown> }[],
  };
  await page.route("**/ui-api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "POST") {
      if (path.endsWith("/terminals"))
        return route.fulfill({ status: 403, json: { code: "FORBIDDEN" } });
      state.writes.push({ path, body: route.request().postDataJSON() });
      return route.fulfill({
        status: 503,
        json: { code: "RUNTIME_UNAVAILABLE" },
      });
    }
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: { items: [{ id: "audit", name: "Customer operations" }] },
      });
    if (path === "/ui-api/workspaces")
      return route.fulfill({ json: { items: workers } });
    if (path === "/ui-api/connection-profiles")
      return route.fulfill(
        state.profileError
          ? { status: 503, json: { code: "STORAGE_UNAVAILABLE" } }
          : {
              json: {
                items: [
                  {
                    id: "team",
                    name: "Team profile",
                    revision: 1,
                    policy: { mode: "blocked", destinations: [] },
                  },
                  {
                    id: "tools",
                    name: "Team tools",
                    revision: 3,
                    policy: {
                      mode: "allowlist",
                      destinations: [
                        "registry-0.example.org:443",
                        "tools.example.org:443",
                      ],
                    },
                  },
                  {
                    id: "open",
                    name: "Fully open",
                    revision: 1,
                    policy: { mode: "open", destinations: [] },
                  },
                  {
                    id: "custom",
                    name: "Development allowlist",
                    revision: 2,
                    policy: {
                      mode: "allowlist",
                      destinations: Array.from(
                        { length: 64 },
                        (_, i) => `registry-${i}.example.org:443`,
                      ),
                    },
                  },
                ],
              },
            },
      );
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/projects/audit/workspaces");
  await expect(page.getByText("Stopped worker", { exact: true })).toBeVisible();
  return state;
}
async function action(page: Page, name: string, worker = "Stopped worker") {
  await page
    .getByRole("link", { name: `Open worker ${worker}`, exact: true })
    .click();
  await page
    .getByRole("navigation", { name: "Worker sections" })
    .getByRole("link", { name: "Settings", exact: true })
    .click();
  if (name !== "Settings")
    await page.getByRole("button", { name, exact: true }).click();
}

test("workers can inspect a large registry allowlist before saving", async ({
  page,
}) => {
  const state = await fixture(page);
  await action(page, "Settings");
  await page
    .getByRole("checkbox", { name: "Development allowlist" })
    .press("Space");
  await expect(
    page.getByRole("checkbox", { name: "Team profile" }),
  ).not.toBeChecked();
  await expect(
    page.getByRole("checkbox", { name: "Fully open" }),
  ).toBeDisabled();
  const last = page.getByText("registry-63.example.org:443");
  await expect(last).toBeHidden();
  await page.getByText("64 allowed destinations").click();
  await expect(last).toBeVisible();
  expect(state.writes).toEqual([]);
  await page.getByRole("checkbox", { name: "Team tools" }).check();
  await page.getByText("65 allowed destinations").click();
  await expect(
    page.getByText("tools.example.org:443", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("registry-0.example.org:443", { exact: true }),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect
    .poll(() => state.writes)
    .toEqual([
      {
        path: "/ui-api/workspaces/ws_0/settings",
        body: {
          idle_timeout_minutes: 60,
          connection_profile_ids: ["custom", "tools"],
        },
      },
    ]);
});

test("worker creation combines allowlists and keeps unrestricted access exclusive", async ({
  page,
}) => {
  const state = await fixture(page);
  await page
    .getByRole("button", { name: "Create worker", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Create worker" });
  await dialog
    .getByRole("textbox", { name: "Worker name" })
    .fill("Dependencies");
  const tools = dialog.getByRole("checkbox", { name: "Team tools" });
  const open = dialog.getByRole("checkbox", { name: "Fully open" });
  await tools.check();
  await open.check();
  await expect(tools).not.toBeChecked();
  await tools.check();
  await expect(open).not.toBeChecked();
  await dialog.getByRole("checkbox", { name: "Development allowlist" }).check();
  await expect(dialog.getByText("65 allowed destinations")).toBeVisible();
  await dialog.getByRole("button", { name: "Create worker" }).click();
  await expect
    .poll(() => state.writes[0]?.body.connection_profile_ids)
    .toEqual(["custom", "tools"]);
  expect(state.writes[0].body).not.toHaveProperty("connection_profile_id");
});

test("linked profiles retain their revisions and carry over to a branch", async ({
  page,
}) => {
  const state = await fixture(page);
  const row = page.getByRole("row", { name: /Open worker Source worker/ });
  await expect(row).toContainText("2 global profiles");
  await expect(row).toContainText("Profile update pending");
  await action(page, "Settings", "Source worker");
  const settings = page.getByRole("region", { name: "Worker settings" });
  await expect(
    settings.getByRole("checkbox", { name: "Team tools" }),
  ).toBeChecked();
  await expect(settings.getByText("v3 · update available")).toBeVisible();
  await page
    .getByRole("button", { name: "Branch worker", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Branch worker" });
  await expect(
    dialog.getByRole("checkbox", { name: "Team tools" }),
  ).toBeChecked();
  await expect(
    dialog.getByRole("checkbox", { name: "Development allowlist" }),
  ).toBeChecked();
  await dialog
    .getByRole("textbox", { name: "New local Git branch" })
    .fill("review");
  await dialog.getByRole("button", { name: "Create branch worker" }).click();
  await expect
    .poll(() => state.writes[0]?.body)
    .toMatchObject({
      parent_id: "ws_1",
      connection_profile_ids: ["custom", "tools"],
    });
});

test("worker creation guards empty names and preserves its draft during pending failure", async ({
  page,
}) => {
  const state = await fixture(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/ui-api/workspaces", async (route) => {
    if (route.request().method() === "POST") await gate;
    await route.fallback();
  });
  await page
    .getByRole("button", { name: "Create worker", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Create worker",
    exact: true,
  });
  const input = dialog.getByRole("textbox", {
    name: "Worker name",
    exact: true,
  });
  await input.fill("   ");
  await expect(
    dialog.getByRole("button", { name: "Create worker", exact: true }),
  ).toBeDisabled();
  await input.press("Enter");
  expect(state.writes).toHaveLength(0);
  await input.fill("Support agent");
  await input.press("Enter");
  await expect(input).toBeDisabled();
  await expect(
    dialog.getByRole("button", { name: "Close", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  release();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(input).toHaveValue("Support agent");
  await expect(input).toBeEnabled();
  expect(state.writes).toHaveLength(1);
});

test("worker settings distinguish failed profile lookup and retry without saving", async ({
  page,
}) => {
  const state = await fixture(page);
  state.profileError = true;
  await page.reload();
  await action(page, "Settings");
  const dialog = page.getByRole("region", {
    name: "Worker settings",
    exact: true,
  });
  await expect(dialog.getByRole("alert")).toBeVisible();
  const profiles = dialog.getByRole("group", {
    name: "Global connection profiles",
  });
  await expect(profiles).toContainText(
    "Selected profiles could not be checked.",
  );
  await expect(profiles.getByRole("checkbox")).toHaveCount(0);
  await dialog
    .getByRole("combobox", { name: "Automatic idle shutdown", exact: true })
    .selectOption("30");
  await expect(
    dialog.getByRole("button", { name: "Save settings", exact: true }),
  ).toBeDisabled();
  state.profileError = false;
  await dialog.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(
    profiles.getByRole("checkbox", { name: "Team profile" }),
  ).toBeChecked();
  await expect(
    dialog.getByRole("combobox", {
      name: "Automatic idle shutdown",
      exact: true,
    }),
  ).toHaveValue("30");
  expect(state.writes).toHaveLength(0);
});

test("copying a file clears a destination that becomes the source and locks pending fields", async ({
  page,
}) => {
  const state = await fixture(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/ui-api/file-handoffs", async (route) => {
    await gate;
    await route.fallback();
  });
  const row = page.getByRole("row", { name: /Open worker Source worker/ });
  await expect(row).toBeVisible();
  await expect(row.getByText(/^Idle(?:$| stop| timeout)/i)).toHaveCount(0);
  await action(page, "Copy a file", "Source worker");
  const dialog = page.getByRole("dialog", {
    name: "Copy a project file",
    exact: true,
  });
  await expect(
    dialog.getByRole("combobox", { name: "From worker", exact: true }),
  ).toHaveValue("ws_1");
  await dialog
    .getByRole("combobox", { name: "To worker", exact: true })
    .selectOption("ws_2");
  await dialog
    .getByRole("textbox", { name: "Source file", exact: true })
    .fill("report.md");
  await dialog
    .getByRole("textbox", { name: "New destination file", exact: true })
    .fill("incoming/report.md");
  await dialog
    .getByRole("combobox", { name: "From worker", exact: true })
    .selectOption("ws_2");
  await expect(
    dialog.getByRole("combobox", { name: "To worker", exact: true }),
  ).toHaveValue("");
  await expect(
    dialog.getByRole("button", { name: "Copy file", exact: true }),
  ).toBeDisabled();
  await dialog
    .getByRole("combobox", { name: "To worker", exact: true })
    .selectOption("ws_1");
  await dialog.getByRole("button", { name: "Copy file", exact: true }).click();
  await expect(
    dialog.getByRole("textbox", { name: "Source file", exact: true }),
  ).toBeDisabled();
  await expect(
    dialog.getByRole("button", { name: "Close", exact: true }),
  ).toBeDisabled();
  release();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(
    dialog.getByRole("textbox", { name: "Source file", exact: true }),
  ).toHaveValue("report.md");
  expect(state.writes).toHaveLength(1);
});

test("worker deletion explains running state and retains confirmation on failure", async ({
  page,
}) => {
  const state = await fixture(page);
  await action(page, "Delete worker", "Source worker");
  const dialog = page.getByRole("dialog", {
    name: "Delete worker?",
    exact: true,
  });
  await expect(dialog.getByRole("status")).toContainText(
    "Deleting stops this worker first",
  );
  await expect(
    dialog.getByRole("button", { name: "Delete worker", exact: true }),
  ).toBeDisabled();
  await dialog
    .getByRole("textbox", {
      name: "Type the worker name to confirm",
      exact: true,
    })
    .fill("Source worker");
  await expect(
    dialog.getByRole("button", { name: "Delete worker", exact: true }),
  ).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", {
      name: "Delete worker",
      exact: true,
    }),
  ).toBeFocused();
  await page.goto("/app/projects/audit/workspaces");
  await action(page, "Delete worker");
  await expect(dialog).toContainText("Private disks remain on the host");
  const confirmation = dialog.getByRole("textbox", {
    name: "Type the worker name to confirm",
    exact: true,
  });
  await confirmation.fill("Wrong worker");
  await expect(
    dialog.getByRole("button", { name: "Delete worker", exact: true }),
  ).toBeDisabled();
  expect(state.writes).toHaveLength(0);
  await confirmation.fill("Stopped worker");
  await dialog
    .getByRole("button", { name: "Delete worker", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(confirmation).toHaveValue("Stopped worker");
  expect(state.writes).toEqual([
    { path: "/ui-api/workspaces/ws_0/delete", body: { confirm_id: "ws_0" } },
  ]);
});

test("worker dialogs remain accessible on narrow screens in both themes", async ({
  page,
}) => {
  test.setTimeout(120000);
  await page.setViewportSize({ width: 320, height: 800 });
  await fixture(page);
  for (const theme of ["dark", "light"]) {
    const toggle = page.getByRole("button", {
      name: `Switch to ${theme} theme`,
      exact: true,
    });
    if (await toggle.count()) await toggle.click();
    for (const name of [
      "Create worker",
      "Settings",
      "Delete worker",
      "Copy a file",
    ]) {
      if (name === "Create worker")
        await page.getByRole("button", { name, exact: true }).click();
      else await action(page, name);
      const dialog =
        name === "Settings"
          ? page.getByRole("region", { name: "Worker settings" })
          : page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await checkAccessibility(page, `${name} ${theme}`);
      expect(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      if (name !== "Settings") {
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
      }
      if (name !== "Create worker")
        await page.goto("/app/projects/audit/workspaces");
    }
  }
});

test("worker creation offers only installed lightweight templates", async ({
  page,
}) => {
  const state = await fixture(page);
  await page.route(
    "**/ui-api/workspaces?templates=1&project_id=audit",
    (route) => route.fulfill({ json: { task_templates: ["claude-task-v1"] } }),
  );
  await page
    .getByRole("button", { name: "Create worker", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Create worker" });
  const agent = dialog.getByRole("combobox", { name: "Agent" });
  await agent.selectOption({ label: "Claude (lightweight)" });
  await expect(agent.locator('option[value="codex-task-v1"]')).toHaveCount(0);
  await expect(
    dialog.getByText(
      /Claude only.*DuckDB.*mise.*desktop apps and web previews.*first start downloads the CLI/,
    ),
  ).toBeVisible();
  await dialog.getByRole("textbox", { name: "Worker name" }).fill("Quick task");
  await dialog.getByRole("button", { name: "Create worker" }).click();
  await expect.poll(() => state.writes.length).toBe(1);
  expect(state.writes[0].body).toMatchObject({
    agent_kind: "codex",
    template_id: "claude-task-v1",
  });
});

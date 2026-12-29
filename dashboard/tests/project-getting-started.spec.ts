import starter from "../src/features/project-plans/london-weather.json" with { type: "json" };
import { readFile } from "node:fs/promises";
import { mockSession } from "./session";
import { test, expect } from "@playwright/test";

test("empty projects expose only Projects navigation and retry sample creation safely", async ({
  page,
}) => {
  const project = {
    id: "sample",
    name: "London Weather",
  };
  let created = false;
  const titles = starter.tasks.map((t) => t.title);
  const cards = starter.tasks.map(
    ({ title, kind, priority, dependencies }, i) => ({
      id: `sample_task_${i}`,
      project_id: "sample",
      title,
      number: i + 1,
      description: "Sample task acceptance criteria",
      stage: "planned",
      revision: 1,
      priority,
      dependencies: dependencies.map(({ task }) => `sample_task_${task - 1}`),
      work: {
        id: `sample_task_${i}`,
        project_id: "sample",
        state: "planned",
        workspace_id: "",
        specification_path: "",
        specification_digest: "",
        kind,
        updated_at: "2026-11-17T10:00:00Z",
      },
    }),
  );
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  await page.route("**/dashboard-api/**", (r) => r.fulfill({ json: {} }));
  await page.route("**/ui-api/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    if (r.request().method() === "POST") {
      writes.push({ path, body: r.request().postDataJSON() });
      if (path === "/ui-api/projects/import") {
        if (writes.length === 1)
          return r.fulfill({
            status: 503,
            json: { code: "STORAGE_UNAVAILABLE" },
          });
        created = true;
        return r.fulfill({ status: 201, json: project });
      }
    }
    if (path === "/ui-api/projects")
      return r.fulfill({ json: { items: created ? [project] : [] } });
    if (path === "/ui-api/board") return r.fulfill({ json: { items: cards } });
    if (path === "/ui-api/work-items")
      return r.fulfill({ json: { items: cards.map((c) => c.work) } });
    return r.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/projects");
  const sidebar = page.locator("#factory-sidebar");
  await expect(
    page.getByRole("heading", { name: "Getting started" }),
  ).toBeVisible();
  await expect(
    sidebar.getByRole("link", { name: "Projects", exact: true }),
  ).toBeVisible();
  for (const name of [
    "Conversations",
    "Overview",
    "Reviews",
    "Agents",
    "Settings",
  ])
    await expect(sidebar.getByRole("link", { name, exact: true })).toHaveCount(
      0,
    );
  await expect(
    sidebar.getByRole("link", { name: "Platform", exact: true }),
  ).toBeVisible();
  const add = page.getByRole("button", {
    name: "Add sample project",
    exact: true,
  });
  await expect(
    page.getByRole("button", { name: /^(Import|Export) (plan|project)$/ }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "New project" }).click();
  const picker = page.getByRole("dialog", { name: "Create project" });
  await picker.getByRole("tab", { name: "Import project" }).click();
  await expect(picker.getByLabel("Project file (.json)")).toBeVisible();
  await expect(picker.getByText(/sample|London Weather/i)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New project" })).toBeFocused();
  await add.press("Enter");
  await expect(page.getByRole("alert")).toBeVisible();
  await add.click();
  await expect(page).toHaveURL(/projects\/sample\/team/);
  for (const title of titles)
    await expect(
      page.getByRole("button", { name: title, exact: true }),
    ).toBeVisible();
  await expect(page.getByText("Not started", { exact: true })).toHaveCount(
    titles.length,
  );
  expect(writes).toHaveLength(2);
  expect(writes[0]).toEqual(writes[1]);
  expect(writes[1].body.plan).toEqual(starter);
  expect(writes[1].body.first_project_only).toBe(true);
  expect(writes[1].body.idempotency_key).toBeTruthy();
  await page.getByRole("button", { name: titles[0], exact: true }).click();
  await expect(
    page.getByText("Sample task acceptance criteria", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await sidebar
    .getByRole("link", { name: "Conversations", exact: true })
    .click();
  await expect(page).toHaveURL(/projects\/sample\/conversations/);
  for (const title of titles)
    await expect(
      page
        .locator(".conversation-work-items")
        .getByText(title, { exact: true }),
    ).toHaveCount(0);

  await sidebar.getByRole("link", { name: "Projects", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "London Weather", exact: true }),
  ).toBeVisible();
  await expect(add).toHaveCount(0);
});

test("a project administrator deletes and returns to clean getting started navigation", async ({
  page,
}) => {
  let deleted = false;
  const afterDeletion: string[] = [];
  await mockSession(page, {
    id: "alice",
    email: "alice@example.com",
    name: "Alice",
  });
  await page.route("**/ui-api/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    if (deleted && path.startsWith("/ui-api/projects/A/"))
      afterDeletion.push(path);
    if (path === "/ui-api/projects")
      return r.fulfill({
        json: { items: deleted ? [] : [{ id: "A", name: "Disposable" }] },
      });
    if (path.endsWith("/members"))
      return r.fulfill({
        json: { items: [], can_manage: true, user_id: "alice" },
      });
    if (path.endsWith("/delete")) {
      expect(r.request().postDataJSON()).toEqual({ confirm_id: "A" });
      deleted = true;
      return r.fulfill({ json: { deleted: true } });
    }
    return r.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/projects/A/settings");
  await page
    .getByRole("button", { name: "Delete project", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Delete project?",
    exact: true,
  });
  await dialog
    .getByLabel("Type the project name to confirm")
    .fill("Disposable");
  await dialog
    .getByRole("button", { name: "Delete project", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Add sample project", exact: true }),
  ).toBeVisible();
  await expect(
    page
      .locator("#factory-sidebar")
      .getByRole("navigation", { name: "Project navigation" }),
  ).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(afterDeletion).toEqual([]);
  expect(
    await page.evaluate(() => localStorage.getItem("workbench.last-project")),
  ).toBeNull();
});

test("London Weather opens the shared dataset list directly at desktop and phone widths", async ({
  page,
}) => {
  const file = {
    dataset_id: "dataset_noaa",
    name: "observations.csv",
    format: "csv",
    size_bytes: 32768,
  };
  const project = {
    id: "weather",
    name: "London Weather",
  };
  const analysis: string[] = [];
  await page.route("**/dashboard-api/**", (r) => r.fulfill({ json: {} }));
  await page.route("**/ui-api/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path.includes("/analysis/")) analysis.push(path);
    const items =
      path === "/ui-api/projects"
        ? [project]
        : path.endsWith("/analysis/datasets")
          ? [file]
          : [];
    return r.fulfill({ json: { items } });
  });
  for (const width of [1360, 360]) {
    await page.setViewportSize({ width, height: 780 });
    await page.goto("/app/projects/weather/datasets");
    const list = page.getByRole("list", { name: "Shared datasets" });
    await expect(
      list.getByRole("button", { name: /^observations.csv/ }),
    ).toBeVisible();
    const header = page
      .getByRole("region", { name: "Project datasets" })
      .locator("header");
    await expect(
      header.getByRole("searchbox", { name: "Search datasets" }),
    ).toBeVisible();
    await expect(page.getByText(/^\d+ shared datasets?$/)).toHaveCount(0);
    const centers = await header
      .locator("h1, input, button")
      .evaluateAll((controls) =>
        controls.map((control) => {
          const { y, height } = control.getBoundingClientRect();
          return y + height / 2;
        }),
      );
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(2);
    await expect(
      page.getByText(/Weather studio|All datasets|Rust starter/),
    ).toHaveCount(0);
    await expect(page.locator("[data-analysis-plot], canvas")).toHaveCount(0);
    await expect(
      page.getByRole("region", { name: "Data sources" }),
    ).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await page.getByRole("button", { name: "Add data" }).press("Enter");
    await page.getByRole("button", { name: "Back to datasets" }).press("Enter");
    await expect(list).toBeVisible();
  }
  expect(
    analysis.filter(
      (path) => !path.endsWith("/datasets") && !path.endsWith("/sources"),
    ),
  ).toEqual([]);
});

test("export from project settings and review the import in New project", async ({
  page,
}) => {
  const source = { id: "source", name: "Release" };
  const copy = { id: "copy", name: "Next release" };
  const projects = [{ id: "other", name: "Other project" }, source];
  const writes: unknown[] = [];
  const card = (number: number, title: string) => ({
    id: `work_${number}`,
    number,
    project_id: source.id,
    title,
    description: "Ticket notes",
    priority: "high",
    stage: "done",
    owner: "alice",
    source: { url: "private" },
    work: { kind: "software", workspace_id: "private", state: "completed" },
  });
  await page.route("**/dashboard-api/**", (r) => r.fulfill({ json: {} }));
  await page.route("**/ui-api/**", (r) => {
    const url = new URL(r.request().url());
    if (r.request().method() === "POST") {
      expect(url.pathname).toBe("/ui-api/projects/import");
      writes.push(r.request().postDataJSON());
      return r.fulfill({ status: 201, json: copy });
    }
    if (url.pathname === "/ui-api/projects")
      return r.fulfill({
        json: { items: writes.length ? [...projects, copy] : projects },
      });
    if (
      url.pathname === "/ui-api/board" &&
      url.searchParams.get("project_id") === source.id
    ) {
      const second = {
        ...card(9, "Publish"),
        dependencies: ["work_3"],
        dependency_modes: { work_3: "integrated" },
      };
      return r.fulfill({
        json: url.searchParams.has("after")
          ? { items: [second] }
          : {
              items: [
                { ...card(1, "Old"), stage: "archived" },
                card(3, "Test"),
              ],
              next: "work_3",
            },
      });
    }
    return r.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/projects");
  await expect(
    page.getByRole("heading", { name: "Projects", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^(Import|Export) (plan|project)$/ }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Add sample project" }),
  ).toHaveCount(0);
  await page.goto("/app/projects/source/settings");
  const download = page.waitForEvent("download");
  await page
    .getByRole("tabpanel", { name: "General" })
    .getByRole("button", { name: "Export project" })
    .press("Enter");
  const file = await download;
  expect(file.suggestedFilename()).toBe("Release.project.json");
  const buffer = await readFile(await file.path());
  const exported = JSON.parse(buffer.toString());
  const task = {
    description: "Ticket notes",
    kind: "software",
    priority: "high",
  };
  expect(exported).toEqual({
    name: "Release",
    version: 1,
    tasks: [
      { ...task, title: "Test", dependencies: [] },
      {
        ...task,
        title: "Publish",
        dependencies: [{ task: 1, mode: "integrated" }],
      },
    ],
  });
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/app/projects");
  await page.getByRole("button", { name: "New project" }).press("Enter");
  const dialog = page.getByRole("dialog", { name: "Create project" });
  const blank = dialog.getByRole("tab", { name: "Blank project" });
  await expect(blank).toHaveAttribute("aria-selected", "true");
  await dialog.getByLabel("Project name").fill("Draft project");
  const importTab = dialog.getByRole("tab", { name: "Import project" });
  await importTab.press("Enter");
  await expect(dialog.getByText(/sample|London Weather/i)).toHaveCount(0);
  const input = dialog.getByLabel("Project file (.json)");
  const upload = {
    name: file.suggestedFilename(),
    mimeType: "application/json",
    buffer,
  };
  await input.setInputFiles({
    ...upload,
    buffer: Buffer.from('{"version":8}'),
  });
  await expect(dialog.getByRole("alert")).toBeVisible();
  await input.setInputFiles(upload);
  await expect(dialog.getByRole("listitem")).toHaveText(["Test", "Publish"]);
  await expect(dialog.getByLabel("Project name")).toHaveValue(source.name);
  await dialog.getByLabel("Project name").fill(copy.name);
  await blank.click();
  await expect(
    dialog.getByRole("textbox", { name: "Project name" }),
  ).toHaveValue("Draft project");
  await importTab.click();
  await expect(
    dialog.getByRole("textbox", { name: "Project name" }),
  ).toHaveValue(copy.name);
  expect(writes).toEqual([]);
  await dialog.getByRole("button", { name: "Create project" }).click();
  await expect(page).toHaveURL(/projects\/copy\/team/);
  expect(writes).toEqual([
    {
      plan: { ...exported, name: copy.name },
      idempotency_key: expect.any(String),
    },
  ]);
});

test("a stale empty list refreshes if another tab already created a project", async ({
  page,
}) => {
  let created = false;
  await page.route("**/dashboard-api/**", (r) => r.fulfill({ json: {} }));
  await page.route("**/ui-api/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === "/ui-api/projects/import") {
      expect(r.request().postDataJSON().first_project_only).toBe(true);
      created = true;
      return r.fulfill({
        status: 409,
        json: { code: "PROJECT_ALREADY_EXISTS" },
      });
    }
    const items =
      path === "/ui-api/projects" && created
        ? [{ id: "existing", name: "Existing project" }]
        : [];
    return r.fulfill({ json: { items } });
  });
  await page.goto("/app/projects");
  const sample = page.getByRole("button", { name: "Add sample project" });
  await sample.click();
  await expect(
    page.getByRole("heading", { name: "Existing project" }),
  ).toBeVisible();
  await expect(sample).toHaveCount(0);
  await page
    .getByRole("textbox", { name: "Search projects" })
    .fill("No matches");
  await expect(page.getByText("No matching projects")).toBeVisible();
  await expect(sample).toHaveCount(0);
});

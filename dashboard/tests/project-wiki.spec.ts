import { unzipSync, strFromU8 } from "fflate";
import { readFile } from "node:fs/promises";
import { test, expect, type BrowserContext } from "@playwright/test";
import { checkAccessibility } from "./accessibility";
import { openDiagram, backToDocument, newWikiItem } from "./design-room-view";

const root = "/app/projects/project_one/documentation";
async function setupWiki(
  context: BrowserContext,
  initialReport = "# System architecture",
) {
  const entries = new Map<
    string,
    { version: string; body: string; file_id: string }
  >();
  const contents = new Map<string, string | Buffer>();
  let boardRevision = 1;
  const diagrams: { id: string; title: string; source: string }[] = [];
  let report = initialReport,
    revision = 1;
  function publish(path: string, body: string) {
    const version = "pf_" + (contents.size + 1);
    const file_id = entries.get(path)?.file_id ?? "file_" + version;
    entries.set(path, { version, body, file_id });
    contents.set(version, body);
    return {
      name: path.split("/").at(-1),
      path,
      version,
      kind: "file",
      file_id,
      size: Buffer.byteLength(body),
    };
  }
  publish("docs/ops/Recovery.md", "# Recovery\n\nRestore the checkpoint.");
  publish("private.md", "# Not a wiki page");
  await context.route("**/ui-api/**", (route) => {
    const url = new URL(route.request().url()),
      path = url.pathname;
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: { items: [{ id: "project_one", name: "Trial" }] },
      });
    if (path.endsWith("/design-room/report")) {
      const input = route.request().postDataJSON();
      expect(input.base_revision).toBe(revision);
      report = input.markdown;
      return route.fulfill({ json: { report_revision: ++revision } });
    }
    if (path.endsWith("/design-room") && route.request().method() === "POST") {
      const data = route.request().postDataJSON();
      expect(data.revision).toBe(boardRevision);
      if (data.diagram_id) {
        const item = diagrams.find((item) => item.id === data.diagram_id)!;
        item.source = data.source;
        return route.fulfill({ json: { revision: ++boardRevision } });
      }
      const id = "diagram_" + (diagrams.length + 1);
      diagrams.push({
        id,
        title: data.new_diagram_title,
        source: data.source ?? "",
      });
      return route.fulfill({
        json: { diagram_id: id, revision: ++boardRevision },
      });
    }
    if (path.endsWith("/design-room"))
      return route.fulfill({
        json: {
          project_id: "project_one",
          revision: boardRevision,
          diagrams,
          report_revision: revision,
          report,
          elements: [],
          source: "flowchart LR\nA --> B",
        },
      });
    if (path.endsWith("/files/delete")) {
      const { path: file, base_version } = route.request().postDataJSON();
      if (entries.get(file)?.version !== base_version)
        return route.fulfill({
          status: 409,
          json: { code: "PROJECT_FILE_CONFLICT" },
        });
      entries.delete(file);
      return route.fulfill({ json: { deleted: true } });
    }
    if (path.endsWith("/files")) {
      if (route.request().method() === "POST") {
        const data = route.request().postDataJSON();
        if ((entries.get(data.path)?.version ?? "") !== data.base_version)
          return route.fulfill({
            status: 409,
            json: { code: "PROJECT_FILE_CONFLICT" },
          });
        const bytes = Buffer.from(data.content, "base64");
        const saved = publish(data.path, bytes.toString("utf8"));
        contents.set(saved.version, bytes);
        return route.fulfill({ status: 201, json: saved });
      }
      return route.fulfill({
        json: {
          items: Array.from(entries, ([path, data]) => ({
            path,
            name: path.split("/").at(-1),
            kind: "file",
            version: data.version,
            file_id: data.file_id,
            size: data.body.length,
          })),
          next: "",
        },
      });
    }
    if (path.endsWith("/content"))
      return route.fulfill({ body: contents.get(path.split("/").at(-2)!) });
    return route.fulfill({ json: { items: [] } });
  });
  return { entries, publish };
}

test("teammates publish, link, find and revise project documentation", async ({
  context,
  page,
}) => {
  const { entries } = await setupWiki(context);
  await page.goto(root);
  await expect(page).toHaveURL(/\/design\?view=report/);
  await expect(
    page
      .getByRole("navigation", { name: "Project navigation" })
      .getByRole("link", { name: "Documentation", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  const index = page.getByRole("navigation", { name: "Documentation pages" });
  await expect(
    page.getByRole("heading", { name: "System architecture" }),
  ).toBeVisible();
  await expect(page.getByRole("img", { name: "Overview" })).toHaveCount(0);
  await expect(index.getByText("private")).toHaveCount(0);
  await newWikiItem(page, "New page");
  await page.getByLabel("Page title").fill("On call");
  const reader = page.locator(".wiki-reader");
  await expect(reader.getByRole("combobox", { name: "Folder" })).toHaveCount(0);
  await expect(reader.getByRole("button", { name: "New folder" })).toHaveCount(
    0,
  );
  await expect(reader.getByText("docs/On call.md")).toHaveCount(0);
  const editor = page.getByLabel("Page Markdown");
  await editor.fill("Read [Recovery](ops/Recovery.md).");
  await editor.press("Control+End");
  await page.getByRole("button", { name: "Insert diagram" }).click();
  await page
    .getByRole("button", { name: "Insert Overview", exact: true })
    .click();
  await openDiagram(page, "Overview");
  await expect(
    page.getByRole("navigation", { name: "Documentation pages" }),
  ).toBeVisible();
  await expect(editor).toBeHidden();
  await page.goBack();
  await expect(editor).toHaveValue(/Recovery/);
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(page.getByRole("heading", { name: "On call" })).toBeVisible();
  const toolbar = page.getByRole("group", { name: "Report actions" });
  await expect(toolbar.getByRole("button")).toHaveCount(1);
  await toolbar.getByRole("button", { name: "Write", exact: true }).click();
  await expect(editor).toHaveValue(/Recovery/);
  await page.getByRole("button", { name: "Publish page" }).click();
  await expect(page.getByRole("button", { name: "Edit page" })).toBeVisible();
  await expect(
    page.getByRole("article").getByRole("img", { name: "Overview" }),
  ).toBeVisible();
  expect(entries.get("docs/On call.md")?.body).toContain(
    "project_one/overview",
  );
  const url = page.url();
  const bob = await context.newPage();
  await bob.goto(root + "?page=docs%2FOn%20call.md");
  await expect(bob).toHaveURL(url);
  await bob.getByRole("button", { name: "Edit page" }).click();
  await bob.getByLabel("Page Markdown").fill("# On call\n\nBob's draft.");
  await page.getByRole("button", { name: "Edit page" }).click();
  await editor.fill(
    "# On call\n\nAsk the lead. Read [Recovery](ops/Recovery.md).",
  );
  await page.getByRole("button", { name: "Publish page" }).click();
  await expect(page.getByRole("article")).toContainText("Ask the lead.");
  await bob.getByRole("button", { name: "Publish page" }).click();
  await expect(bob.getByLabel("Page Markdown")).toHaveValue(/Bob's draft/);
  await bob.getByText("Latest published Markdown").click();
  await expect(bob.locator(".wiki-conflict pre")).toContainText(
    "Ask the lead.",
  );
  await page
    .getByRole("article")
    .getByRole("link", { name: "Recovery" })
    .click();
  await expect(page.getByRole("article")).toContainText(
    "Restore the checkpoint.",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Search pages" }).click();
  await expect(index).toBeVisible();
  await page.getByLabel("Find pages").fill("on call");
  await expect(index.getByRole("link")).toHaveCount(1);
  await index.getByRole("link", { name: "On call" }).click();
  await expect(index).toBeHidden();
  await page.reload();
  await expect(page.getByRole("article")).toContainText("Ask the lead.");
  const remove = page.getByRole("button", { name: "Delete page", exact: true });
  await remove.click();
  const confirm = page.getByRole("dialog", { name: "Delete “On call”?" });
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("article")).toContainText("Ask the lead.");
  await remove.click();
  await confirm.getByRole("button", { name: "Delete page" }).click();
  await expect(
    page.getByRole("heading", { name: "System architecture" }),
  ).toBeVisible();
  expect(entries.has("docs/On call.md")).toBe(false);
  expect(entries.has("docs/ops/Recovery.md")).toBe(true);
  await bob.getByRole("button", { name: "Continue from this version" }).click();
  await bob.getByRole("button", { name: "Publish page" }).click();
  await expect(bob.getByText(/A teammate deleted this page/)).toBeVisible();
  await expect(bob.getByLabel("Page Markdown")).toHaveValue(/Bob's draft/);
  await expect(
    bob.getByRole("button", { name: "Publish page" }),
  ).toBeDisabled();
  await page.goto(url);
  await expect(
    page.getByRole("heading", { name: "Page unavailable" }),
  ).toBeVisible();
});

test("preview and write share one position beside the page title", async ({
  page,
  context,
}) => {
  await setupWiki(context);
  await page.goto(root);
  await newWikiItem(page, "New page");
  const title = page.getByLabel("Page title");
  await title.fill("Launch checklist and release notes for all teams");
  await page.getByLabel("Page Markdown").fill("Ready to publish");
  const toolbar = page.getByRole("group", { name: "Report actions" });
  const preview = toolbar.getByRole("button", { name: "Preview", exact: true });
  const write = toolbar.getByRole("button", { name: "Write", exact: true });
  for (const width of [1800, 1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(preview).toBeInViewport({ ratio: 1 });
    const before = (await preview.boundingBox())!;
    const field = (await title.boundingBox())!;
    expect(before.y + before.height / 2).toBeCloseTo(
      field.y + field.height / 2,
    );
    for (const name of ["Cancel", "Publish page"]) {
      const button = toolbar.getByRole("button", { name, exact: true });
      await expect(button).toBeInViewport({ ratio: 1 });
      expect((await button.boundingBox())!.y).toBe(before.y);
    }
    await preview.click();
    await expect(write).toBeVisible();
    expect(await write.boundingBox()).toEqual(before);
    await write.click();
    await expect(preview).toBeVisible();
    expect(await preview.boundingBox()).toEqual(before);
  }
});

test("organize pages in subfolders and link across branches", async ({
  context,
  page,
}) => {
  const { entries, publish } = await setupWiki(context);
  publish("docs/Teams/Support/Handbook.md", "# Handbook");
  publish("docs/Teams/Engineering/Handbook.md", "# Engineering");
  publish("docs/Teams/Support/Incidents/Checklist.md", "# Checklist");
  publish("docs/Decision log.md", "# Decisions");
  await page.goto(root);
  const index = page.getByRole("navigation", { name: "Documentation pages" });
  const teams = index.getByRole("button", { name: "Teams", exact: true });
  await expect(teams).toHaveAttribute("aria-expanded", "false");
  const search = page.getByRole("button", { name: "Search pages" });
  const field = index.getByRole("searchbox", { name: "Find pages" });
  await expect(field).toBeHidden();
  await search.click();
  await expect(field).toBeFocused();
  await field.fill("Support");
  await expect(index.getByRole("link", { name: "Handbook" })).toHaveCount(1);
  await field.press("Escape");
  await expect(field).toBeHidden();
  await expect(search).toBeFocused();
  await search.click();
  await expect(field).toHaveValue("");
  await page.getByRole("button", { name: "Close search" }).click();
  await expect(field).toBeHidden();
  await expect(teams).toHaveAttribute("aria-expanded", "false");
  await teams.click();
  await index.getByRole("button", { name: "Support", exact: true }).click();
  await index
    .getByRole("button", { name: "Incidents", exact: true })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "New page" }).click();
  const title = page.getByLabel("Page title");
  await title.fill("First/response");
  await expect(page.getByRole("alert")).toContainText("without slashes");
  const editor = page.getByLabel("Page Markdown");
  await editor.fill("See ");
  const save = page.getByRole("button", { name: "Publish page" });
  await expect(save).toBeDisabled();
  await title.fill("First response");
  await editor.press("Control+End");
  await page.getByRole("button", { name: "Link page" }).click();
  await page.getByLabel("Search documentation").fill("recover");
  await page.getByRole("button", { name: "ops/Recovery" }).click();
  await expect(editor).toHaveValue("See [Recovery](../../../ops/Recovery.md)");
  await openDiagram(page, "Overview");
  await page.goBack();
  await expect(title).toHaveValue("First response");
  await save.click();
  const target = "docs/Teams/Support/Incidents/First response.md";
  await expect(
    page.getByRole("heading", { name: "First response" }),
  ).toBeVisible();
  expect(entries.get(target)?.body).toContain("../../../ops/Recovery.md");
  await page.reload();
  await expect(
    index.getByRole("link", { name: "First response" }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("heading", { name: "First response" }),
  ).toBeVisible();
  await teams.click();
  await page.getByRole("button", { name: "Incidents", exact: true }).click();
  await expect(
    index.getByRole("button", { name: "Incidents", exact: true }),
  ).toBeFocused();
  await page
    .getByRole("article")
    .getByRole("link", { name: "Recovery" })
    .click();
  await expect(page.getByRole("article")).toContainText(
    "Restore the checkpoint.",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Pages", exact: true }).click();
  await index
    .getByRole("button", { name: "ops", exact: true })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "New page" }).click();
  await page.getByLabel("Page title").fill("First response");
  await editor.fill("Another branch");
  await save.click();
  await expect(page.getByRole("article")).toContainText("Another branch");
  expect(entries.has("docs/ops/First response.md")).toBe(true);
});

test("create empty folders and share page order without changing file paths", async ({
  context,
  page,
}) => {
  const { publish, entries } = await setupWiki(context);
  publish(
    "docs/Introduction.md",
    "# Introduction\n\nRead [Recovery](ops/Recovery.md).",
  );
  publish("docs/Decisions.md", "# Decisions");
  publish("docs/Working agreements.md", "# Working agreements");
  publish("docs/Engineering/Releases.md", "# Releases");
  await page.goto(root + "?page=docs%2FIntroduction.md");
  const nav = page.getByRole("navigation", { name: "Documentation pages" });
  const pages = nav.locator(".wiki-leaf a");
  await expect(pages).toHaveText([
    "System architecture",
    "Decisions",
    "Introduction",
    "Overview",
    "Working agreements",
  ]);
  await newWikiItem(page, "New folder");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Folder name").fill("Engineering/Runbooks");
  await dialog.getByRole("button", { name: "Create folder" }).click();
  await expect(nav.getByText("Empty folder")).toBeVisible();
  await page.reload();
  const engineering = nav.getByRole("button", {
    name: "Engineering",
    exact: true,
  });
  await engineering.click();
  const folder = nav.getByRole("button", { name: "Runbooks", exact: true });
  await expect(folder).toBeVisible();
  const first = nav.getByRole("link", { name: "Introduction" });
  await first.dragTo(nav.getByRole("link", { name: "Decisions" }), {
    targetPosition: { x: 40, y: 3 },
  });
  await expect(pages).toHaveText([
    "Releases",
    "System architecture",
    "Introduction",
    "Decisions",
    "Overview",
    "Working agreements",
  ]);
  await nav.getByRole("button", { name: "Actions for Decisions" }).click();
  await page.getByRole("menuitem", { name: "Move down" }).click();
  await expect(pages).toHaveText([
    "Releases",
    "System architecture",
    "Introduction",
    "Overview",
    "Decisions",
    "Working agreements",
  ]);
  await first.dragTo(folder);
  await expect(pages).toHaveText([
    "Introduction",
    "Releases",
    "System architecture",
    "Overview",
    "Decisions",
    "Working agreements",
  ]);
  await expect(
    page.getByRole("button", { name: "Runbooks", exact: true }),
  ).toHaveCount(2);
  await newWikiItem(page, "New page");
  await page.getByRole("button", { name: "Link page" }).click();
  await dialog.getByLabel("Search documentation").fill("Runbooks");
  await dialog
    .getByRole("button", { name: "Engineering/Runbooks/Introduction" })
    .click();
  await expect(page.getByLabel("Page Markdown")).toHaveValue(
    "[Introduction](Introduction.md)",
  );
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await first.click();
  await expect(page.getByRole("article")).toContainText("Read Recovery");
  const other = await context.newPage();
  await other.goto(page.url());
  const tree = other.getByRole("navigation", { name: "Documentation pages" });
  await expect(tree.locator(".wiki-leaf a")).toHaveText([
    "Introduction",
    "Releases",
    "System architecture",
    "Overview",
    "Decisions",
    "Working agreements",
  ]);
  await other.setViewportSize({ width: 390, height: 844 });
  await other.getByRole("button", { name: "Pages", exact: true }).click();
  await tree.getByRole("button", { name: "Actions for Introduction" }).click();
  await other.getByRole("menuitem", { name: "Move page…" }).click();
  await other.getByLabel("Destination").selectOption("docs");
  await other.getByLabel("Position").selectOption("docs/Decisions.md");
  await other.getByRole("button", { name: "Move page", exact: true }).click();
  await expect(tree.locator(".wiki-leaf a")).toHaveText([
    "Releases",
    "System architecture",
    "Overview",
    "Introduction",
    "Decisions",
    "Working agreements",
  ]);
  expect(entries.has("docs/Introduction.md")).toBe(true);
  expect(entries.has("docs/Engineering/Runbooks/Introduction.md")).toBe(false);
  await page.reload();
  await page
    .getByRole("article")
    .getByRole("link", { name: "Recovery" })
    .click();
  await expect(page.getByRole("article")).toContainText(
    "Restore the checkpoint.",
  );
  const recovery = nav.getByRole("link", { name: "Recovery", exact: true });
  await recovery.dragTo(page.locator(".wiki-heading"));
  await expect(
    nav.locator('[data-page="docs/ops/Recovery.md"]'),
  ).toHaveAttribute("data-parent", "docs");
  await expect(recovery).toHaveAttribute("aria-current", "page");
});

test("folder changes protect newer layouts and allow removing an empty subfolder", async ({
  context,
  page,
}) => {
  const { publish, entries } = await setupWiki(context);
  const path = "docs/.harbormaster-wiki.json";
  await page.goto(root);
  const nav = page.getByRole("navigation", { name: "Documentation pages" });
  await newWikiItem(page, "New folder");
  const dialog = page.getByRole("dialog");
  const name = dialog.getByLabel("Folder name");
  const create = dialog.getByRole("button", { name: "Create folder" });
  await name.fill("../outside");
  await expect(create).toBeDisabled();
  await name.fill("ops");
  await expect(create).toBeDisabled();
  await name.fill("Team");
  const concurrent = publish(
    path,
    JSON.stringify({ format: 1, folders: ["docs/Engineering"], order: {} }),
  );
  await create.click();
  await expect(dialog.getByRole("alert")).toContainText("A teammate changed");
  expect(entries.get(path)?.version).toBe(concurrent.version);
  await expect(
    dialog.getByRole("option", { name: "Engineering" }),
  ).toBeAttached();
  await create.click();
  await expect(dialog).toBeHidden();
  await nav
    .getByRole("button", { name: "Actions for Team", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "New subfolder" }).click();
  await expect(dialog.getByLabel("Parent folder")).toHaveValue("docs/Team");
  await name.fill("Archive");
  await create.click();
  await nav.getByRole("button", { name: "Actions for Archive" }).click();
  await page.getByRole("menuitem", { name: "Remove folder" }).click();
  await dialog.getByRole("button", { name: "Remove folder" }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(
    nav.getByRole("button", { name: "Engineering", exact: true }),
  ).toBeVisible();
  await nav.getByRole("button", { name: "Team", exact: true }).click();
  await expect(nav.getByText("Empty folder")).toBeVisible();
  await expect(nav.getByText("Archive")).toHaveCount(0);
});

test("create folders in place from the tree without leaving a page draft", async ({
  page,
  context,
}) => {
  const { entries } = await setupWiki(context);
  await page.goto(root);
  const nav = page.getByRole("navigation", { name: "Documentation pages" });
  await newWikiItem(page, "New page");
  await page.getByLabel("Page title").fill("Draft");
  await page.getByLabel("Page Markdown").fill("Keep this draft.");
  const ops = nav.getByRole("button", { name: "ops", exact: true });
  const menu = page.getByRole("menu", { name: "Wiki actions" });
  const newFolder = menu.getByRole("menuitem", { name: "New folder" });
  const name = nav.getByRole("textbox", { name: "Folder name" });
  await ops.click({ button: "right" });
  await expect(menu).toBeVisible();
  await newFolder.click();
  await expect(name).toBeFocused();
  await name.fill("Response");
  await name.press("Enter");
  const response = nav.getByRole("button", { name: "Response", exact: true });
  await expect(response).toBeFocused();
  await response.press("ArrowLeft");
  await expect(response).toHaveAttribute("aria-expanded", "false");
  await response.press("ArrowLeft");
  await expect(ops).toBeFocused();
  await ops.press("Shift+F10");
  await expect(newFolder).toBeFocused();
  await page.keyboard.press("Enter");
  await name.fill("Response");
  await expect(nav.getByRole("alert")).toContainText("already exists");
  await name.press("Escape");
  await expect(name).toHaveCount(0);
  await expect(ops).toBeFocused();
  const recovery = nav.getByRole("link", { name: "Recovery", exact: true });
  await recovery.click({ button: "right" });
  await newFolder.click();
  await name.fill("Team/Standards");
  await name.press("Enter");
  await expect(
    nav.getByRole("button", { name: "Standards", exact: true }),
  ).toBeVisible();
  await nav
    .locator(".wiki-tree")
    .click({ button: "right", position: { x: 5, y: 5 } });
  await newFolder.click();
  await name.fill("Handbook");
  await name.press("Enter");
  await expect(
    nav.getByRole("button", { name: "Handbook", exact: true }),
  ).toBeVisible();
  expect(
    JSON.parse(entries.get("docs/.harbormaster-wiki.json")!.body).folders,
  ).toEqual(
    expect.arrayContaining([
      "docs/Handbook",
      "docs/ops/Response",
      "docs/ops/Team/Standards",
    ]),
  );
  await expect(page.getByLabel("Page Markdown")).toHaveValue(
    "Keep this draft.",
  );
  await newWikiItem(page, "New folder");
  const dialog = page.getByRole("dialog", { name: "New folder" });
  await expect(dialog.getByLabel("Folder name")).toBeFocused();
  await dialog.getByLabel("Folder name").press("Escape");
  await expect(dialog).toBeHidden();
  await newWikiItem(page, "New folder");
  await dialog.getByLabel("Parent folder").selectOption("docs/Handbook");
  await dialog.getByLabel("Folder name").fill("Principles");
  await dialog.getByLabel("Folder name").press("Enter");
  await expect(page.locator('[data-slot="dropdown-menu-content"]')).toHaveCount(
    0,
  );
  await expect(
    nav.getByRole("button", { name: "Principles", exact: true }),
  ).toBeFocused();
});

test("open the tree menu on touch and create inside the chosen folder", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  try {
    const { entries } = await setupWiki(context);
    const page = await context.newPage();
    await page.goto(root);
    await page.getByRole("button", { name: "Pages", exact: true }).tap();
    const nav = page.getByRole("navigation", { name: "Documentation pages" });
    const ops = nav.getByRole("button", { name: "ops", exact: true });
    await ops.dispatchEvent("pointerdown", {
      pointerType: "touch",
      clientX: 85,
      clientY: 290,
    });
    const menu = page.getByRole("menu", { name: "Wiki actions" });
    await expect(menu).toBeVisible();
    await page
      .locator('[data-folder="docs/ops"]')
      .dispatchEvent("pointerup", { pointerType: "touch" });
    await menu.getByRole("menuitem", { name: "New folder" }).tap();
    await nav.getByLabel("Folder name").fill("Releases");
    await nav.getByRole("button", { name: "Create folder" }).tap();
    const releases = nav.getByRole("button", { name: "Releases", exact: true });
    await expect(releases).toBeVisible();
    await releases.click({ button: "right" });
    await menu.getByRole("menuitem", { name: "New page" }).click();
    await page.getByLabel("Page title").fill("Launch");
    await page.getByLabel("Page Markdown").fill("Release notes");
    await page.getByRole("button", { name: "Publish page" }).tap();
    await expect(page.getByRole("heading", { name: "Launch" })).toBeVisible();
    expect(entries.has("docs/ops/Releases/Launch.md")).toBe(true);
  } finally {
    await context.close();
  }
});

test("optional icons follow a page without modifying its Markdown or URL", async ({
  context,
  page,
}) => {
  const { entries } = await setupWiki(context);
  await page.goto(root);
  const nav = page.getByRole("navigation", { name: "Documentation pages" });
  const link = nav.getByRole("link", { name: "Launch checklist", exact: true });
  const change = page.getByRole("button", { name: "Change page icon" });
  const picker = page.getByRole("dialog", { name: "Page icon" });
  await newWikiItem(page, "New page");
  await page.getByLabel("Page title").fill("Launch checklist");
  await page.getByRole("button", { name: "Add page icon" }).click();
  await picker.getByRole("button", { name: "Rocket" }).click();
  await page.getByLabel("Page Markdown").fill("Ready for launch.");
  await page.getByRole("button", { name: "Publish page" }).click();
  await expect(link).toContainText("🚀");
  const original = entries.get("docs/Launch checklist.md");
  expect(original?.body).toBe("# Launch checklist\n\nReady for launch.\n");
  const url = page.url();
  await page.reload();
  await expect(change).toContainText("🚀");
  await change.click();
  const custom = picker.getByLabel("Custom emoji");
  await custom.fill("🐳🐳");
  await expect(
    picker.getByRole("button", { name: "Use", exact: true }),
  ).toBeDisabled();
  await custom.fill("👩🏽‍💻");
  await custom.press("Enter");
  await expect(link).toContainText("👩🏽‍💻");
  await link.dragTo(nav.getByRole("button", { name: "ops", exact: true }));
  await expect(
    nav.getByRole("button", { name: "ops", exact: true }),
  ).toHaveAttribute("aria-expanded", "true");
  await page.reload();
  await expect(link).toContainText("👩🏽‍💻");
  await page.getByRole("button", { name: "Edit page" }).click();
  await change.click();
  await picker.getByRole("button", { name: "Remove icon" }).click();
  await page.getByRole("button", { name: "Publish page" }).click();
  await expect(page.getByRole("button", { name: "Edit page" })).toBeVisible();
  await expect(link).toHaveText("Launch checklist");
  await expect(page).toHaveURL(url);
  expect(entries.get("docs/Launch checklist.md")).toEqual(original);
});

test("the shared report and project files use one full-size editor and keep their links when renamed", async ({
  page,
  context,
}) => {
  const { entries } = await setupWiki(context);
  await page.goto(root);
  const nav = page.getByRole("navigation", { name: "Documentation pages" });
  const title = page.getByLabel("Page title");
  const pane = page.getByRole("region", { name: "Document pages" });
  const toolbar = page.getByRole("group", { name: "Report actions" });
  const checkEditor = async (label: string) => {
    const editor = page.getByLabel(label);
    await expect(editor).toBeVisible();
    await expect(
      toolbar.getByRole("group", { name: "Markdown formatting" }),
    ).toBeVisible();
    await expect(
      toolbar.getByRole("button", { name: "Link page" }),
    ).toBeVisible();
    const bounds = (await pane.boundingBox())!;
    const input = (await editor.boundingBox())!;
    expect(input.width).toBeCloseTo(bounds.width);
    expect(input.height).toBeCloseTo(bounds.height);
    expect(input.x).toBeCloseTo(bounds.x);
    expect(input.y).toBeCloseTo(bounds.y);
  };
  const plan = nav.getByRole("link", { name: "System architecture" });
  await expect(plan).toHaveAttribute("aria-current", "page");
  await plan.dragTo(nav.getByRole("button", { name: "ops", exact: true }));
  await expect(nav.getByRole("status")).toHaveText("Page order saved");
  await toolbar.getByRole("button", { name: "Edit Markdown" }).click();
  await checkEditor("Design plan Markdown");
  await title.fill("Service design");
  const report = page.getByLabel("Design plan Markdown");
  await expect(report).toHaveValue("# Service design");
  await report.press("Control+End");
  await report.press("Enter");
  await report.press("Enter");
  await toolbar.getByRole("button", { name: "Link page" }).click();
  await page.getByRole("button", { name: "ops/Recovery" }).click();
  await toolbar.getByRole("button", { name: "Save document" }).click();
  await expect(nav.getByRole("link", { name: "Service design" })).toBeVisible();
  await page.reload();
  await expect(
    nav.getByRole("button", { name: "ops", exact: true }),
  ).toHaveAttribute("aria-expanded", "true");
  await page
    .getByRole("article")
    .getByRole("link", { name: "Recovery" })
    .click();
  await page.getByRole("button", { name: "Rename page" }).click();
  await expect(title).toBeFocused();
  await checkEditor("Page Markdown");
  const url = page.url();
  await expect(title).toHaveValue("Recovery");
  await title.fill("Restore [v2]");
  await expect(page.getByLabel("Page Markdown")).toHaveValue(
    "# Restore \\[v2\\]\n\nRestore the checkpoint.",
  );
  await toolbar.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("heading", { name: "Recovery" })).toBeVisible();
  await toolbar.getByRole("button", { name: "Edit page" }).click();
  await title.fill("Restore [v2]");
  await toolbar.getByRole("button", { name: "Preview" }).click();
  await expect(
    page.getByRole("heading", { name: "Restore [v2]" }),
  ).toBeVisible();
  await toolbar.getByRole("button", { name: "Write", exact: true }).click();
  await toolbar.getByRole("button", { name: "Publish page" }).click();
  await expect(nav.getByRole("link", { name: "Restore [v2]" })).toBeVisible();
  await expect(page).toHaveURL(url);
  expect(entries.get("docs/ops/Recovery.md")?.body).toBe(
    "# Restore \\[v2\\]\n\nRestore the checkpoint.",
  );
  await page.reload();
  await page.getByRole("button", { name: "Search pages" }).click();
  await nav.getByRole("searchbox").fill("restore");
  await expect(nav.getByRole("link", { name: "Restore [v2]" })).toBeVisible();
  await newWikiItem(page, "New page");
  await checkEditor("Page Markdown");
  await page.setViewportSize({ width: 390, height: 844 });
  await checkEditor("Page Markdown");
  await toolbar.getByRole("button", { name: "Link page" }).click();
  await page.getByRole("button", { name: "ops/Restore [v2]" }).click();
  await expect(page.getByLabel("Page Markdown")).toHaveValue(
    "[Restore \\[v2\\]](ops/Recovery.md)",
  );
});

test("collapse the wiki without losing a draft or folder state", async ({
  page,
  context,
}) => {
  const { publish } = await setupWiki(context);
  publish("docs/Launch.md", "# Launch");
  publish(
    "docs/.harbormaster-wiki.json",
    JSON.stringify({
      format: 1,
      folders: [],
      order: {},
      icons: { "docs/Launch.md": "🚀" },
    }),
  );
  await page.goto(root + "?page=docs%2Fops%2FRecovery.md");
  const nav = page.getByRole("navigation", { name: "Documentation pages" });
  const ops = nav.getByRole("button", { name: "ops", exact: true });
  const collapse = page.getByRole("button", { name: "Collapse wiki sidebar" });
  const expand = page.getByRole("button", { name: "Expand wiki sidebar" });
  await expect(ops).toHaveAttribute("aria-expanded", "true");
  await expect(ops).toHaveText("ops");
  await expect(nav.getByRole("heading", { name: "Pages" })).toHaveCount(0);
  await expect(nav.locator(".wiki-folder a")).toHaveCount(0);
  await expect(nav.getByText(/Drag pages/)).toHaveCount(0);
  await page.getByRole("button", { name: "Edit page" }).click();
  const editor = page.getByLabel("Page Markdown");
  await editor.fill("Draft stays open.");
  const width = (await editor.boundingBox())!.width;
  await collapse.click();
  await expect(nav).toBeVisible();
  expect((await nav.boundingBox())!.width).toBe(48);
  await expect(ops).toBeVisible();
  await expect(ops).toHaveText("");
  const recovery = nav.getByRole("link", { name: "Recovery", exact: true });
  const launch = nav.getByRole("link", { name: "Launch", exact: true });
  await expect(recovery).toHaveAttribute("aria-current", "page");
  await expect(recovery.locator("svg")).toBeVisible();
  await expect(launch).toHaveText("🚀");
  await recovery.hover();
  await expect(page.getByRole("tooltip")).toHaveText("ops / Recovery");
  await ops.click();
  await expect(recovery).toBeHidden();
  await ops.press("ArrowRight");
  await expect(recovery).toBeVisible();
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  expect((await editor.boundingBox())!.width).toBeGreaterThan(width + 200);
  await expand.press("Enter");
  await expect(ops).toHaveAttribute("aria-expanded", "true");
  await expect(editor).toHaveValue("Draft stays open.");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await collapse.click();
  await page.reload();
  await expect(expand).toBeVisible();
  await expect(launch).toBeVisible();
  await launch.click();
  await expect(page.getByRole("heading", { name: "Launch" })).toBeVisible();
  await expect(expand).toBeVisible();
  await expect(launch).toHaveAttribute("aria-current", "page");
  await recovery.click();
  await expect(page.getByRole("heading", { name: "Recovery" })).toBeVisible();
  await page
    .locator(".wiki-reader")
    .getByRole("button", { name: "ops", exact: true })
    .click();
  await expect(ops).toBeFocused();
  await ops.press("Shift+F10");
  await page.getByRole("menuitem", { name: "New page" }).click();
  await expect(page.getByLabel("Page title")).toBeVisible();
  expect(new URL(page.url()).searchParams.get("page")).toBe("new/docs/ops");
});

test("compact wiki actions open search and folder creation in the full sidebar", async ({
  page,
  context,
}) => {
  await setupWiki(context);
  await page.goto(root);
  const collapse = page.getByRole("button", { name: "Collapse wiki sidebar" });
  const nav = page.getByRole("navigation", { name: "Documentation pages" });
  await collapse.click();
  await page.getByRole("button", { name: "Search pages" }).click();
  const search = nav.getByRole("searchbox");
  await expect(search).toBeFocused();
  await search.press("Escape");
  await collapse.click();
  await nav
    .getByRole("button", { name: "ops", exact: true })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "New folder" }).click();
  await expect(collapse).toBeVisible();
  await expect(nav.getByLabel("Folder name")).toBeFocused();
});

test("toggle all nested folders in the full and compact wiki", async ({
  page,
  context,
}) => {
  const { publish } = await setupWiki(context);
  publish("docs/ops/Incidents/Checklist.md", "# Checklist");
  publish("docs/Teams/Support/Handbook.md", "# Handbook");
  await page.goto(root);
  const nav = page.getByRole("navigation", { name: "Documentation pages" });
  const expand = page.getByRole("button", { name: "Expand all folders" });
  const collapse = page.getByRole("button", { name: "Collapse all folders" });
  const ops = nav.getByRole("button", { name: "ops", exact: true });
  const teams = nav.getByRole("button", { name: "Teams", exact: true });
  const checklist = nav.getByRole("link", { name: "Checklist" });
  const handbook = nav.getByRole("link", { name: "Handbook" });
  await expand.click();
  await expect(checklist).toBeVisible();
  await expect(handbook).toBeVisible();
  await ops.click();
  await teams.click();
  await expect(expand).toBeEnabled();
  await ops.click();
  await collapse.click();
  await expect(ops).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "Collapse wiki sidebar" }).click();
  await expand.press("Enter");
  await expect(checklist).toBeVisible();
  await expect(handbook).toBeVisible();
  await collapse.click();
  await expect(checklist).toBeHidden();
  await expect(handbook).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Expand wiki sidebar" }),
  ).toBeVisible();
});

test("create a whiteboard diagram at the cursor without losing the draft", async ({
  context,
  page,
}) => {
  await setupWiki(context);
  await page.goto(root);
  await newWikiItem(page, "New page");
  await page.getByLabel("Page title").fill("Review");
  const editor = page.getByLabel("Page Markdown");
  await editor.fill("BeforeAfter");
  await editor.evaluate((el: HTMLTextAreaElement) =>
    el.setSelectionRange(6, 6),
  );
  const formatting = page.getByRole("group", { name: "Markdown formatting" });
  const diagram = formatting.getByRole("button", { name: "Insert diagram" });
  await diagram.click();
  await page.getByRole("button", { name: "Create diagram" }).click();
  await page.getByLabel("Diagram name").fill("Review process");
  await page.getByLabel("Mermaid source").fill("");
  const create = page.getByRole("button", { name: "Create and insert" });
  await expect(create).toBeDisabled();
  await page
    .getByLabel("Mermaid source")
    .fill("flowchart LR\n A[Open] --> B[Approve]");
  await expect(
    page.getByRole("img", { name: "Diagram preview" }),
  ).toBeVisible();
  await create.click();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(
    /Before\n\n```harbormaster-diagram\nproject_one\/diagram_1\n```\n\nAfter/,
  );
  await diagram.click();
  await expect(
    page.getByRole("button", { name: "Insert Review process" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  const figure = page.getByRole("img", { name: "Review process" });
  await expect(figure).toBeVisible();
  const initial = await figure.getAttribute("src");
  const edit = page.getByRole("button", {
    name: "Edit diagram Review process",
  });
  await edit.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Edit diagram" });
  await expect(dialog.getByLabel("Mermaid source")).toHaveValue(/Approve/);
  await dialog
    .getByLabel("Mermaid source")
    .fill("flowchart LR\n A[Open] --> B[Review] --> C[Release]");
  await dialog.getByRole("button", { name: "Publish diagram" }).click();
  await expect(figure).not.toHaveAttribute("src", initial!);
  await page
    .getByRole("link", { name: "Open diagram page Review process" })
    .click();
  await expect(page).toHaveURL(/diagram=diagram_1/);
  await expect(page.locator("svg.pele-flowchart")).toContainText("Release");
  await backToDocument(page);
  await page.getByRole("button", { name: "Write", exact: true }).click();
  await expect(editor).toHaveValue(
    /Before[\s\S]+project_one\/diagram_1[\s\S]+After/,
  );
});

test("insert a table and project images, publish, reuse and export them", async ({
  context,
  page,
}) => {
  const { entries } = await setupWiki(context);
  await page.goto(root);
  await newWikiItem(page, "New page");
  await page.getByLabel("Page title").fill("Guide");
  const editor = page.getByLabel("Page Markdown");
  await editor.fill("![External](https://example.com/blocked.png)");
  await editor.press("Control+End");
  await page.getByRole("button", { name: "Insert table" }).click();
  await page.getByRole("button", { name: "3 columns, 2 rows" }).click();
  await expect(editor).toBeFocused();
  await editor.pressSequentially("Name");
  await expect(editor).toHaveValue(/\| Name \| Column 2 \| Column 3 \|/);
  await editor.press("Control+End");
  const png = await page.screenshot({
    clip: { x: 0, y: 0, width: 80, height: 60 },
  });
  const image = page
    .getByRole("group", { name: "Markdown formatting" })
    .getByRole("button", { name: "Insert image" });
  await image.click();
  const dialog = page.getByRole("dialog", { name: "Insert image" });
  const upload = dialog.getByLabel("Upload image");
  const confirm = dialog.getByRole("button", { name: "Insert image" });
  await upload.setInputFiles({
    name: "invalid.png",
    mimeType: "image/png",
    buffer: Buffer.from("invalid"),
  });
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(confirm).toBeDisabled();
  await upload.setInputFiles({
    name: "sample.png",
    mimeType: "image/png",
    buffer: png,
  });
  await dialog.getByLabel("Alt text").fill("A [screenshot]");
  await confirm.click();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(
    /\/ui-api\/projects\/project_one\/file-versions\/pf_3\/content/,
  );
  await page.getByRole("button", { name: "Publish page" }).click();
  await expect(page.getByRole("button", { name: "Edit page" })).toBeVisible();
  await page.reload();
  const article = page.getByRole("article");
  await expect(
    article.getByRole("columnheader", { name: "Name" }),
  ).toBeVisible();
  await expect(article.getByRole("row")).toHaveCount(3);
  await expect(
    article.getByRole("img", { name: "A [screenshot]" }),
  ).toHaveJSProperty("naturalWidth", 80);
  await expect(article.getByRole("img")).toHaveCount(1);
  await expect(article).toContainText("External");
  for (const format of ["HTML", "PDF"]) {
    await page.getByRole("button", { name: "Export", exact: true }).click();
    await expect(
      page.getByRole("menuitem", { name: "Copy to wiki" }),
    ).toHaveCount(0);
    const download = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: "Download " + format }).click();
    const contents = await readFile((await (await download).path())!);
    if (format === "HTML")
      expect(contents.toString()).toContain(
        "data:image/png;base64," + png.toString("base64"),
      );
    else expect(contents.toString("latin1")).toContain("/Subtype /Image");
  }
  await page.getByRole("button", { name: "Edit page" }).click();
  await editor.press("Control+End");
  await image.click();
  await dialog.getByLabel("Project files").selectOption("pf_3");
  await confirm.click();
  await expect(editor).toHaveValue(/pf_3\/content[\s\S]+pf_3\/content/);
  await expect(editor).toBeFocused();
  expect(
    [...entries.keys()].filter((path) => path.endsWith(".png")),
  ).toHaveLength(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(image).toBeInViewport({ ratio: 1 });
  await expect(
    page.getByRole("button", { name: "Insert diagram" }),
  ).toBeInViewport({ ratio: 1 });
  await expect
    .poll(async () =>
      page
        .getByRole("group", { name: "Markdown formatting" })
        .getByRole("button")
        .evaluateAll(
          (buttons) =>
            new Set(buttons.map((button) => button.getBoundingClientRect().y))
              .size,
        ),
    )
    .toBe(1);
});

test("only a document opens the same diagram with a return link", async ({
  context,
  page,
}) => {
  const embed = "\n\n```harbormaster-diagram\nproject_one/overview\n```";
  const { publish } = await setupWiki(context, "# System architecture" + embed);
  publish("docs/Guide.md", "# Guide" + embed);
  const back = page.getByRole("link", { name: "Back to document" });
  const openEmbed = page.getByRole("link", {
    name: "Open diagram page Overview",
  });
  for (const url of [root, root + "?page=docs%2FGuide.md"]) {
    await page.goto(url);
    await openEmbed.click();
    await expect(back).toBeVisible();
    await openDiagram(page, "Overview");
    await page.reload();
    await expect(
      page.getByRole("region", { name: "Shared whiteboard" }),
    ).toBeVisible();
    await expect(back).toHaveCount(0);
    await page.goBack();
    await backToDocument(page);
    await expect(openEmbed).toBeVisible();
    await openDiagram(page, "Overview");
    await page.goBack();
    await expect(openEmbed).toBeVisible();
  }
});

test("documentation and diagram pages are searchable and usable on a phone and desktop", async ({
  context,
  page,
}) => {
  await setupWiki(context);
  await page.routeWebSocket("**/design-room/live*", (socket) =>
    socket.send(JSON.stringify({ connections: 1 })),
  );
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/app/projects/project_one/design");
    await expect(
      page.getByRole("heading", { name: "Documentation", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByRole("article", { name: "Report content" }),
    ).toContainText("System architecture");
    await checkAccessibility(page, "Documentation at " + width);
    await page.getByRole("button", { name: "Search pages" }).click();
    await page.getByLabel("Find pages").fill("overv");
    const pages = page.getByRole("navigation", { name: "Documentation pages" });
    await expect(pages.getByRole("link")).toHaveCount(1);
    const design = pages.getByRole("link", { name: "Overview", exact: true });
    await design.press("Enter");
    await expect(page).toHaveURL(/design\?diagram=overview$/);
    await expect(
      page.getByRole("button", { name: "Edit source" }),
    ).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await checkAccessibility(page, "Diagram at " + width);
    await page.reload();
    await expect(
      page.getByRole("region", { name: "Shared whiteboard" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Back to document" }),
    ).toHaveCount(0);
  }
});

test("a teammate can follow a shared diagram link without its private thread", async ({
  context,
  page,
}) => {
  await setupWiki(context);
  await page.route("**/design-room?thread=private*", (route) =>
    route.fulfill({ status: 404, json: { code: "DESIGN_THREAD_NOT_FOUND" } }),
  );
  await page.goto(
    "/app/projects/project_one/design?thread=private&diagram=overview&page=docs%2Fops%2FRecovery.md",
  );
  await expect(
    page.getByRole("region", { name: "Shared whiteboard" }),
  ).toBeVisible();
  await expect(page).not.toHaveURL(/thread=/);
  await backToDocument(page);
  await expect(page.getByRole("article")).toContainText(
    "Restore the checkpoint.",
  );
  await page.goto("/app/projects/project_one/design?diagram=missing");
  await expect(
    page.getByRole("heading", { name: "Diagram unavailable" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit source" })).toHaveCount(
    0,
  );
});

test("documents and diagrams share one tree, including folder creation, keyboard order and moves", async ({
  context,
  page,
}) => {
  const { entries, publish } = await setupWiki(context);
  publish("docs/Notes.md", "# Notes");
  await page.goto(root);
  const pages = page.getByRole("navigation", { name: "Documentation pages" });
  await expect(pages.getByRole("heading", { name: "Designs" })).toHaveCount(0);
  const rows = pages.locator(".wiki-leaf a");
  await expect(rows).toHaveText(["System architecture", "Notes", "Overview"]);
  const ops = pages.getByRole("button", { name: "ops", exact: true });
  await ops.press("Shift+F10");
  await page.getByRole("menuitem", { name: "New diagram" }).click();
  await page.getByLabel("Diagram name").fill("Request flow");
  await page.getByRole("button", { name: "Create diagram" }).click();
  const flow = pages.getByRole("link", { name: "Request flow" });
  await expect(flow).toHaveAttribute("aria-current", "page");
  await expect(ops).toHaveAttribute("aria-expanded", "true");
  const group = pages.locator('ul[data-parent="docs/ops"]');
  await expect(group.locator(".wiki-leaf a")).toHaveText([
    "Recovery",
    "Request flow",
  ]);
  await page.reload();
  await expect(flow).toBeVisible();
  await group.getByRole("link", { name: "Recovery" }).press("ArrowDown");
  await expect(flow).toBeFocused();
  await pages.getByRole("button", { name: "Actions for Request flow" }).click();
  await page.getByRole("menuitem", { name: "Move up" }).click();
  await expect(group.locator(".wiki-leaf a")).toHaveText([
    "Request flow",
    "Recovery",
  ]);
  await page.getByRole("button", { name: "Search pages" }).click();
  await page.getByLabel("Find pages").fill("ops/request");
  await expect(rows).toHaveText(["Request flow"]);
  await page.getByLabel("Find pages").press("Escape");
  await flow.dragTo(pages.getByRole("link", { name: "Notes" }), {
    targetPosition: { x: 25, y: 2 },
  });
  await expect(rows).toHaveText([
    "Recovery",
    "System architecture",
    "Request flow",
    "Notes",
    "Overview",
  ]);
  await expect(flow).toHaveAttribute("aria-current", "page");
  await expect(page).toHaveURL(/diagram=diagram_1/);
  expect([...entries.keys()].filter((key) => key.includes("diagram"))).toEqual(
    [],
  );
  await page.reload();
  await expect(rows).toHaveText([
    "System architecture",
    "Request flow",
    "Notes",
    "Overview",
  ]);
  await newWikiItem(page, "New page");
  await page.getByRole("button", { name: "Link page" }).click();
  await page.getByRole("button", { name: "Request flow", exact: true }).click();
  await expect(page.getByLabel("Page Markdown")).toHaveValue(
    "[Request flow](?diagram=diagram_1)",
  );
  await page.getByLabel("Page title").fill("Request guide");
  await page.getByRole("button", { name: "Publish page" }).click();
  await page
    .getByRole("article")
    .getByRole("link", { name: "Request flow" })
    .click();
  await expect(flow).toHaveAttribute("aria-current", "page");
  await page.getByRole("link", { name: "Back to document" }).click();
  await expect(
    pages.getByRole("link", { name: "Request guide" }),
  ).toHaveAttribute("aria-current", "page");
});

test("export documentation downloads a portable published vault and a single page", async ({
  context,
  page,
}) => {
  const { publish } = await setupWiki(
    context,
    "# System architecture\n\n[Restore](ops/Recovery.md#steps)",
  );
  publish("docs/.obsidian/settings.md", "private settings");
  publish(
    "docs/Results.md",
    "```harbormaster-visualization\nws_one/breakdown\n```",
  );
  await context.route("**/artifacts/breakdown**", (route) =>
    route.fulfill({
      json:
        route.request().method() === "POST"
          ? {
              columns: [
                { name: "Region", type: "string" },
                { name: "Count", type: "number" },
              ],
              rows: [
                ["North", 1],
                ["South", 2],
              ],
              has_more: false,
              truncated: false,
              sampled: false,
            }
          : {
              schema_version: "1.0",
              artifact_id: "breakdown",
              type: "chart",
              title: "Regions",
              visualization: {
                chart_type: "pie",
                encoding: { category: "Region", value: "Count" },
              },
            },
    }),
  );
  publish(
    "docs/Guide.markdown",
    [
      "# Guide",
      "[Plan](?view=report)",
      "[Board](?diagram=overview)",
      "```harbormaster-diagram\nproject_one/overview\n```",
      "![sample](/ui-api/projects/project_one/file-versions/pf_300/content)",
    ].join("\n\n"),
  );
  publish(
    "docs/.harbormaster-wiki.json",
    JSON.stringify({
      format: 1,
      folders: ["docs/Support", "docs/Empty"],
      order: { "docs/Support": ["docs/ops/Recovery.md"] },
    }),
  );
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  await context.route("**/file-versions/pf_300/content", (route) =>
    route.fulfill({ body: png }),
  );
  await page.goto(root + "?page=docs%2FGuide.markdown");
  await page.getByRole("button", { name: "Edit page" }).click();
  await page.getByLabel("Page Markdown").fill("private unsaved text");
  const button = page.getByRole("button", { name: "Export documentation" });
  await button.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Export documentation" });
  await expect(dialog).toBeVisible();
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Download ZIP" }).click();
  const archive = unzipSync(await readFile(await (await download).path()));
  expect(
    Object.keys(archive)
      .filter((path) => path.endsWith(".md"))
      .sort(),
  ).toEqual([
    "Guide.md",
    "Home.md",
    "Overview.md",
    "Results.md",
    "Support/Recovery.md",
    "System architecture.md",
  ]);
  expect(archive["Empty/"]).toBeDefined();
  expect(strFromU8(archive["Results.md"])).toContain(
    "![Regions](Attachments/figure-1.svg)",
  );
  expect(strFromU8(archive["Attachments/figure-1.svg"])).toContain("<svg");
  expect(strFromU8(archive["System architecture.md"])).toContain(
    "[Restore](Support/Recovery.md#steps)",
  );
  const guide = strFromU8(archive["Guide.md"]);
  expect(guide).toContain("[Plan](System%20architecture.md)");
  expect(guide).toContain("[Board](Overview.md)");
  expect(guide).toContain("```mermaid\nflowchart LR");
  expect(guide).toContain("![sample](Attachments/image-1.png)");
  expect(guide).not.toContain("private");
  expect(Buffer.from(archive["Attachments/image-1.png"])).toEqual(png);
  expect(
    JSON.parse(strFromU8(archive[".harbormaster/manifest.json"])).notes,
  ).toHaveLength(5);
  await page.setViewportSize({ width: 390, height: 844 });
  await button.click();
  await dialog
    .getByRole("combobox", { name: "Include" })
    .selectOption("docs/Guide.markdown");
  await dialog.getByRole("button", { name: "Download ZIP" }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Linked page not included",
  );
  const single = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Download anyway" }).click();
  const note = unzipSync(await readFile(await (await single).path()));
  expect(Object.keys(note).sort()).toEqual([
    ".harbormaster/manifest.json",
    "Attachments/image-1.png",
    "Guide.md",
  ]);
  await expect(page.getByLabel("Page Markdown")).toHaveValue(
    "private unsaved text",
  );
});

test("an export checks for newer pages, retries and keeps colliding notes distinct", async ({
  context,
  page,
}) => {
  const { publish } = await setupWiki(context);
  publish("docs/CON.md", "[one](Overview.md) and [two](overview.markdown)");
  publish("docs/Overview.md", "# First");
  publish("docs/overview.markdown", "# Second");
  await page.goto(root);
  await page.getByRole("button", { name: "Export documentation" }).click();
  // Change a published file between the initial listing and the download.
  await context.route(
    "**/file-versions/pf_1/content",
    async (route) => {
      publish("docs/ops/Recovery.md", "# Updated during export");
      await route.fallback();
    },
    { times: 1 },
  );
  const dialog = page.getByRole("dialog", { name: "Export documentation" });
  await dialog.getByRole("button", { name: "Download ZIP" }).click();
  await expect(dialog.getByRole("alert")).toContainText("wiki changed");
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Retry" }).click();
  const archive = unzipSync(await readFile(await (await download).path()));
  expect(strFromU8(archive["ops/Recovery.md"])).toContain(
    "# Updated during export",
  );
  const targets = Array.from(
    strFromU8(archive["_CON.md"]).matchAll(/\]\((.*?)\)/g),
    (match) => decodeURIComponent(match[1]),
  );
  expect(
    targets.map((path) => strFromU8(archive[path]).split("---\n").at(-1)),
  ).toEqual(["# First", "# Second"]);
  const paths = Object.keys(archive).map((name) => name.toLowerCase());
  expect(new Set(paths).size).toBe(paths.length);
});

test("wiki properties, aliases, embeds, backlinks and stable IDs survive vault exports", async ({
  context,
  page,
}) => {
  const { publish } = await setupWiki(context);
  const image = publish("docs/images/Small.png", "placeholder");
  await context.route(
    "**/file-versions/" + image.version + "/content",
    (route) =>
      route.fulfill({
        body: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "base64",
        ),
      }),
  );
  const header =
    "---\naliases: [Runbook, Emergency]\ntags: [ops/production]\nowner: Alice\n---\n";
  publish(
    "docs/ops/Recovery.md",
    header +
      "# Recovery\n\n## Restore service\n\nRestart the service.\n\n## Verify\n\nCheck health.",
  );
  publish(
    "docs/Start.md",
    [
      "# Start",
      "> [!warning] Before you begin\n> Check backups.",
      "[[Runbook#Restore service|Start recovery]]",
      "![[Emergency#Restore service]]",
      "#ops/setup",
      "![[Small.png|64x32]]",
      "[[#Example]]",
      "## Example",
      "`[[Unlinked]]`",
      "```mermaid\nflowchart LR\nA --> B\n```",
    ].join("\n\n"),
  );
  publish(
    "docs/.harbormaster-wiki.json",
    JSON.stringify({
      format: 1,
      folders: ["docs/Support"],
      order: { "docs/Support": ["docs/ops/Recovery.md", "docs/Start.md"] },
      icons: { "docs/ops/Recovery.md": "🛟" },
    }),
  );
  await page.goto(root + "?page=docs%2FStart.md");
  const article = page.getByRole("article");
  await expect(article.locator(".wiki-callout strong")).toHaveText(
    "Before you begin",
  );
  await expect(article.locator(".wiki-embed")).toContainText(
    "Restart the service.",
  );
  await expect(article.locator(".wiki-embed")).not.toContainText(
    "Check health.",
  );
  await expect(
    article.getByRole("img", { name: "Mermaid diagram" }),
  ).toBeVisible();
  await expect(
    article.getByRole("link", { name: "Example", exact: true }),
  ).toHaveAttribute("href", "#wiki-example");
  await expect(article.locator("#wiki-example")).toHaveText("Example");
  await expect(article.locator("code")).toContainText("[[Unlinked]]");
  await expect(article.getByRole("img", { name: "Small.png" })).toHaveCSS(
    "width",
    "64px",
  );
  const downloadVault = async () => {
    await page.getByRole("button", { name: "Export documentation" }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download ZIP" }).click();
    return unzipSync(await readFile(await (await download).path()));
  };
  const archive = await downloadVault();
  const home = strFromU8(archive["Home.md"]);
  expect(home).toContain("🛟 [Recovery](Support/Recovery.md)");
  expect(home.indexOf("Recovery.md")).toBeLessThan(home.indexOf("Start.md"));
  expect(strFromU8(archive["Support/Start.md"])).toContain(
    "![[Attachments/image-1.png|64x32]]",
  );
  const original = strFromU8(archive["Support/Recovery.md"]);
  expect(original).toContain("owner: Alice");
  expect(original).toContain("harbormaster_id: project_one/file_");
  expect(strFromU8(archive["Support/Start.md"])).toContain(
    "[[Support/Recovery#Restore service|Start recovery]]",
  );
  await article.getByRole("link", { name: "Start recovery" }).click();
  await expect(article.locator("#wiki-restore-service")).toHaveText(
    "Restore service",
  );
  await expect(page).toHaveURL(/#wiki-restore-service$/);
  await expect(article).not.toContainText("owner: Alice");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const plain = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Download Markdown" }).click();
  const md = await readFile(await (await plain).path(), "utf8");
  expect(md).toContain("owner: Alice");
  expect(md.match(/harbormaster_id: .*/)?.[0]).toBe(
    original.match(/harbormaster_id: .*/)?.[0],
  );
  const details = page.getByRole("complementary", { name: "Page details" });
  await expect(details.getByRole("link", { name: "Start" })).toHaveCount(1);
  await expect(details).toContainText("#ops/production");
  await page.setViewportSize({ width: 390, height: 844 });
  await details.scrollIntoViewIfNeeded();
  await details.getByRole("button", { name: "#ops/production" }).click();
  await expect(page.getByLabel("Find pages")).toHaveValue("#ops/production");
  await page.getByLabel("Find pages").fill("#ops/setup");
  const nav = page.getByRole("navigation", { name: "Documentation pages" });
  await expect(nav.getByRole("link", { name: "Start" })).toHaveCount(1);
  await expect(nav.getByRole("link", { name: "Recovery" })).toHaveCount(0);
  await page.getByLabel("Find pages").press("Escape");
  await page.getByRole("button", { name: "Edit page" }).click();
  await page.getByLabel("Page title").fill("New recovery");
  await expect(page.getByLabel("Page Markdown")).toHaveValue(
    header +
      "# New recovery\n\n## Restore service\n\nRestart the service.\n\n## Verify\n\nCheck health.",
  );
  await page.getByRole("button", { name: "Publish page" }).click();
  await expect(page.getByRole("button", { name: "Edit page" })).toBeVisible();
  const updated = strFromU8((await downloadVault())["Support/Recovery.md"]);
  expect(updated.match(/harbormaster_id: .*/)?.[0]).toBe(
    original.match(/harbormaster_id: .*/)?.[0],
  );
  expect(updated.match(/harbormaster_version: .*/)?.[0]).not.toBe(
    original.match(/harbormaster_version: .*/)?.[0],
  );
  expect(updated).toContain("New recovery");
});

import { test, expect, type BrowserContext } from "@playwright/test";
import { changeRoomView } from "./design-room-view";

const root = "/app/projects/project_one/documentation";
async function setupWiki(context: BrowserContext) {
  const entries = new Map<string, { version: string; body: string }>();
  const contents = new Map<string, string>();
  function publish(path: string, body: string) {
    const version = "pf_" + (contents.size + 1);
    entries.set(path, { version, body });
    contents.set(version, body);
    return {
      name: path.split("/").at(-1),
      path,
      version,
      kind: "file",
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
    if (path.endsWith("/design-room"))
      return route.fulfill({
        json: {
          project_id: "project_one",
          revision: 1,
          report: "# System architecture",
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
        return route.fulfill({
          status: 201,
          json: publish(
            data.path,
            Buffer.from(data.content, "base64").toString("utf8"),
          ),
        });
      }
      return route.fulfill({
        json: {
          items: Array.from(entries, ([path, data]) => ({
            path,
            name: path.split("/").at(-1),
            kind: "file",
            version: data.version,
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
      .getByRole("list", { name: "Design room views" })
      .getByRole("link", { name: "Documentation", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  const index = page.getByRole("navigation", { name: "Documentation pages" });
  await expect(
    page.getByRole("heading", { name: "System architecture" }),
  ).toBeVisible();
  await expect(page.getByRole("img", { name: "Overview" })).toBeVisible();
  await expect(index.getByText("private")).toHaveCount(0);
  await page.getByRole("link", { name: "New page" }).click();
  await page.getByLabel("Page title").fill("On call");
  const editor = page.getByLabel("Page Markdown");
  await editor.fill("Read [Recovery](ops/Recovery.md).");
  await editor.press("Control+End");
  await page.getByRole("button", { name: "Insert diagram" }).click();
  await page
    .getByRole("button", { name: "Insert Overview", exact: true })
    .click();
  await changeRoomView(page, "Whiteboard");
  await expect(
    page.getByRole("navigation", { name: "Documentation pages" }),
  ).toBeHidden();
  await expect(editor).toBeHidden();
  await changeRoomView(page, "Conversation");
  await changeRoomView(page, "Documentation");
  await expect(editor).toHaveValue(/Recovery/);
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(page.getByRole("heading", { name: "On call" })).toBeVisible();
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
  await page.getByRole("button", { name: "Pages", exact: true }).click();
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

test("organize pages in subfolders and link across branches", async ({
  context,
  page,
}) => {
  const { entries, publish } = await setupWiki(context);
  publish("docs/Teams/Support/Handbook.md", "# Handbook");
  publish("docs/Teams/Engineering/Handbook.md", "# Engineering");
  publish("docs/Decision log.md", "# Decisions");
  await page.goto(root);
  const index = page.getByRole("navigation", { name: "Documentation pages" });
  const teams = index.getByRole("button", { name: "Teams" });
  await expect(teams).toHaveAttribute("aria-expanded", "false");
  await page.getByLabel("Find pages").fill("Support");
  await expect(index.getByRole("link", { name: "Handbook" })).toHaveCount(1);
  await page.getByLabel("Find pages").clear();
  await expect(teams).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("link", { name: "New folder" }).click();
  await page
    .getByRole("combobox", { name: "Folder" })
    .selectOption("docs/Teams");
  const folder = page.getByRole("textbox", { name: "New folder" });
  await folder.fill("../invalid");
  await page.getByLabel("Page title").fill("First response");
  const editor = page.getByLabel("Page Markdown");
  await editor.fill("See ");
  const save = page.getByRole("button", { name: "Publish page" });
  await expect(save).toBeDisabled();
  await folder.fill("Support/Incidents");
  await editor.press("Control+End");
  await page.getByRole("button", { name: "Link page" }).click();
  await page.getByLabel("Search documentation").fill("recover");
  await page.getByRole("button", { name: "ops/Recovery" }).click();
  await expect(editor).toHaveValue("See [Recovery](../../../ops/Recovery.md)");
  await folder.fill("Support");
  await expect(page.getByText(/You changed folders/)).toBeVisible();
  await folder.fill("Support/Incidents");
  await changeRoomView(page, "Whiteboard");
  await changeRoomView(page, "Documentation");
  await expect(folder).toHaveValue("Support/Incidents");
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
  await expect(index.getByRole("button", { name: "Incidents" })).toBeFocused();
  await page
    .getByRole("article")
    .getByRole("link", { name: "Recovery" })
    .click();
  await expect(page.getByRole("article")).toContainText(
    "Restore the checkpoint.",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Pages", exact: true }).click();
  await index.getByRole("link", { name: "Add page to ops" }).click();
  await expect(page.getByRole("combobox", { name: "Folder" })).toHaveValue(
    "docs/ops",
  );
  await page.getByLabel("Page title").fill("First response");
  await editor.fill("Another branch");
  await save.click();
  await expect(page.getByRole("article")).toContainText("Another branch");
  expect(entries.has("docs/ops/First response.md")).toBe(true);
});

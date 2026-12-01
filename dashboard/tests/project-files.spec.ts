import { expect, test } from "@playwright/test";

const root = "/ui-api/projects/audit";
const commit = "a".repeat(40);

test("saved files support filtering, folder navigation and versioned saves", async ({
  page,
}) => {
  const writes: unknown[] = [];
  let version = "pf_first";
  await page.route("**/ui-api/**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/ui-api/projects")
      return route.fulfill({
        json: { items: [{ id: "audit", name: "Audit" }] },
      });
    if (url.pathname === `${root}/files`) {
      const report = {
        name: "report.txt",
        path: "results/report.txt",
        kind: "file",
        size: 12,
        version,
      };
      if (request.method() === "POST") {
        writes.push(request.postDataJSON());
        version = "pf_next";
        return route.fulfill({ status: 201, json: { ...report, version } });
      }
      return route.fulfill({
        json: {
          next: "",
          items:
            url.searchParams.get("folder") === "results"
              ? [
                  report,
                  {
                    name: "notes.txt",
                    path: "results/notes.txt",
                    kind: "file",
                    size: 0,
                    version: "pf_notes",
                  },
                ]
              : [{ name: "results", kind: "folder", path: "results", size: 0 }],
        },
      });
    }
    if (url.pathname.includes("/file-versions/"))
      return route.fulfill({
        contentType: "application/octet-stream",
        body: "fixture line\nsecond line",
      });
    return route.fulfill({ json: { items: [] } });
  });

  await page.goto("/app/projects/audit/files");
  const items = page.getByRole("list", { name: "Folder contents" });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  for (const height of [800, 1080]) {
    await page.setViewportSize({ width: 1440, height });
    const board = await page.locator(".file-browser").boundingBox();
    expect(height - board!.y - board!.height).toBe(20);
  }
  await items.getByRole("button", { name: "results" }).click();
  await expect(
    page.getByRole("button", { name: "Parent folder" }),
  ).toBeVisible();
  const save = page.getByRole("button", {
    name: "Save to project",
    exact: true,
  });
  const gitTab = page.getByRole("button", { name: "Git repositories" });
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    const tabBox = (await gitTab.boundingBox())!;
    const saveBox = (await save.boundingBox())!;
    expect(saveBox.x).toBeGreaterThanOrEqual(tabBox.x + tabBox.width);
    expect(
      Math.abs(saveBox.y + saveBox.height / 2 - tabBox.y - tabBox.height / 2),
    ).toBeLessThan(2);
  }
  await save.click();
  const upload = page.getByRole("dialog", { name: "Save to project" });
  await expect(upload.getByLabel("Project file path")).toHaveValue("results/");
  await upload.getByRole("button", { name: "Cancel" }).click();
  await expect(save).toBeFocused();
  await page
    .getByRole("textbox", { name: "Filter files on this page" })
    .fill("report");
  await expect(items.getByRole("button", { name: /notes.txt/ })).toHaveCount(0);
  await items.getByRole("button", { name: /report.txt/ }).click();
  const preview = page.getByRole("region", { name: "File preview" });
  await expect(preview.getByText("second line")).toBeVisible();
  await preview.getByRole("button", { name: "Wrap lines" }).click();
  await expect(
    preview.getByRole("button", { name: "Wrap lines" }),
  ).toHaveAttribute("aria-pressed", "true");
  await preview.getByRole("button", { name: "New version" }).click();
  const dialog = page.getByRole("dialog", { name: "Save a new version" });
  await dialog.getByLabel("File", { exact: true }).setInputFiles({
    name: "updated.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("updated"),
  });
  await dialog.getByRole("button", { name: "Save new version" }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual([
    expect.objectContaining({
      path: "results/report.txt",
      base_version: "pf_first",
      content: "dXBkYXRlZA==",
    }),
  ]);
  await expect(preview.getByRole("link", { name: "Download" })).toHaveAttribute(
    "href",
    `${root}/file-versions/pf_next/content`,
  );
  await page.getByRole("button", { name: "Parent folder" }).click();
  await expect(items.getByRole("button", { name: "results" })).toBeVisible();
});

test("Git browsing uses the same preview and keeps the displayed commit", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/ui-api/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/ui-api/projects")
      return route.fulfill({
        json: { items: [{ id: "audit", name: "Audit" }] },
      });
    if (url.pathname === `${root}/repositories`)
      return route.fulfill({
        json: {
          items: [{ id: "forge_one", repository: "team/docs", host: "office" }],
        },
      });
    if (url.pathname.endsWith("/tree"))
      return route.fulfill({
        json: {
          commit,
          more: false,
          items: [
            { name: "README.md", kind: "file" },
            { name: "vendor", kind: "submodule" },
          ],
        },
      });
    if (url.pathname.endsWith("/file")) {
      expect(url.searchParams.get("commit")).toBe(commit);
      expect(url.searchParams.get("name")).toBe("README.md");
      return route.fulfill({
        contentType: "application/octet-stream",
        body: "# Read me",
      });
    }
    return route.fulfill({ json: { items: [], next: "" } });
  });

  await page.goto("/app/projects/audit/files");
  await page.getByRole("button", { name: "Git repositories" }).click();
  await expect(
    page.getByRole("button", { name: "Save to project" }),
  ).toHaveCount(0);
  const repository = await page
    .getByRole("combobox", { name: "Repository", exact: true })
    .boundingBox();
  const manage = await page
    .getByRole("button", { name: "Manage linked repositories" })
    .boundingBox();
  expect(repository!.x + repository!.width).toBeLessThanOrEqual(manage!.x);
  expect(
    (await page.getByLabel("Branch", { exact: true }).boundingBox())!.width,
  ).toBeGreaterThan(120);
  const items = page.getByRole("list", { name: "Folder contents" });
  await expect(items.getByRole("button", { name: /vendor/ })).toBeDisabled();
  await items.getByRole("button", { name: "README.md" }).click();
  const preview = page.getByRole("region", { name: "File preview" });
  await expect(preview.getByText("# Read me")).toBeVisible();
  await expect(preview.getByRole("link", { name: "Download" })).toHaveAttribute(
    "href",
    new RegExp(commit),
  );
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await expect(items).toBeHidden();
  const back = page.getByRole("button", { name: "Back to files" });
  await expect(back).toBeFocused();
  await back.press("Enter");
  await expect(items.getByRole("button", { name: "README.md" })).toBeFocused();
  await expect(preview).toBeHidden();
});

test("Project files opens the main checkout and switches to uncommitted task files", async ({
  page,
}) => {
  const project = "audit";
  const base = "/ui-api/projects/audit/checkouts/";
  await page.route("**/ui-api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: { items: [{ id: project, name: "Audit" }] },
      });
    if (path === "/ui-api/workspaces")
      return route.fulfill({
        json: {
          items: [{ id: "ws_a", project_id: project, project_worktrees: true }],
        },
      });
    if (path === "/ui-api/work-items")
      return route.fulfill({
        json: {
          items: [
            { id: "work_a", project_id: project, file_space: "worktree" },
          ],
        },
      });
    if (path === "/ui-api/board")
      return route.fulfill({
        json: { items: [{ id: "work_a", title: "Build the app" }] },
      });
    if (path.startsWith(base)) {
      if (route.request().method() === "POST") {
        expect(path).toBe(base + "work_a/files");
        expect(route.request().postDataJSON()).toEqual({
          path: "app/index.html",
        });
        return route.fulfill({
          json: {
            path: "app/index.html",
            content: Buffer.from("uncommitted edit").toString("base64"),
          },
        });
      }
      return route.fulfill({
        json: {
          paths:
            path === base + "main/files" ? ["README.md"] : ["app/index.html"],
        },
      });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/projects/audit/files");
  const items = page.getByRole("list", { name: "Folder contents" });
  await expect(items.getByRole("button", { name: /README.md/ })).toBeVisible();
  await page
    .getByRole("combobox", { name: "Checkout" })
    .selectOption({ label: "Build the app" });
  await items.getByRole("button", { name: "app", exact: true }).click();
  await items.getByRole("button", { name: /index.html/ }).click();
  await expect(page.getByLabel("File contents")).toContainText(
    "uncommitted edit",
  );
  await page.getByRole("combobox", { name: "Checkout" }).selectOption("main");
  await expect(items.getByRole("button", { name: /README.md/ })).toBeVisible();
  await expect(page.getByText("uncommitted edit")).toHaveCount(0);
});

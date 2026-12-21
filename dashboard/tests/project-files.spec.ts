import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

const root = "/ui-api/projects/audit";
const commit = "a".repeat(40);

test("checkout files and project uploads share a filter, folder tree and preview", async ({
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
    if (url.pathname === root + "/checkouts/main/files") {
      return route.fulfill({
        json:
          request.method() === "POST"
            ? { content: Buffer.from("checkout contents").toString("base64") }
            : { paths: ["results/report.txt", "README.md"] },
      });
    }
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
          items: [
            report,
            {
              name: "notes.txt",
              path: "results/notes.txt",
              kind: "file",
              size: 0,
              version: "pf_notes",
            },
          ],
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
  await expect(
    page.getByRole("button", { name: "Collapse Explorer" }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.getByRole("button", { name: "Saved files", exact: true }),
  ).toHaveCount(0);
  const items = page.getByRole("list", { name: "Folder contents" });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  for (const [width, height] of [
    [1440, 800],
    [2048, 1080],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    const [board, header, sidebar] = await page
      .locator(".file-browser")
      .evaluate((browser) =>
        [
          browser,
          document.querySelector(".factory-header")!,
          browser.querySelector("aside")!,
        ].map((element) => element.getBoundingClientRect().toJSON()),
      );
    expect(board.top).toBe(header.bottom);
    expect(board.left).toBe(header.left);
    expect(board.right).toBe(header.right);
    expect(sidebar.top).toBe(board.top);
    expect(sidebar.bottom).toBe(height);
    expect(board.bottom).toBe(height);
  }
  await expect(
    page.getByRole("button", { name: "Import from worker" }),
  ).toHaveCount(0);
  await items.getByRole("button", { name: "results" }).click();
  await expect(items.getByRole("button", { name: "results" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  const save = page.getByRole("button", {
    name: "Upload files",
    exact: true,
  });
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(page.getByLabel("File location")).toHaveCount(0);
    await expect(
      page.getByRole("complementary", { name: "Explorer" }),
    ).toBeVisible();
    await expect(save).toBeInViewport();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  }
  const chooser = page.waitForEvent("filechooser");
  await save.click();
  const pick = await chooser;
  expect(pick.isMultiple()).toBe(true);
  await pick.setFiles({
    name: "draft.md",
    mimeType: "text/plain",
    buffer: Buffer.from("Draft"),
  });
  const upload = page.getByRole("dialog", { name: "Upload project files" });
  await expect(upload.getByLabel("Project path for draft.md")).toHaveValue(
    "results/draft.md",
  );
  await upload.getByRole("button", { name: "Cancel" }).click();
  await expect(save).toBeFocused();
  await page
    .getByRole("textbox", { name: "Filter repository files" })
    .fill("report");
  await expect(items.getByRole("button", { name: /notes.txt/ })).toHaveCount(0);
  await items.getByRole("button", { name: /report.txt/ }).click();
  const preview = page.getByRole("region", { name: "File preview" });
  await expect(preview.getByRole("code")).toContainText("checkout contents");
  await preview
    .getByLabel("File source")
    .selectOption({ label: "Project upload" });
  await expect(
    preview.getByRole("code").getByText("second line", { exact: true }),
  ).toBeVisible();
  await preview.getByRole("button", { name: "Wrap lines" }).click();
  await expect(
    preview.getByRole("button", { name: "Wrap lines" }),
  ).toHaveAttribute("aria-pressed", "true");
  await preview.getByRole("button", { name: "New version" }).click();
  const dialog = page.getByRole("dialog", { name: "Save a new version" });
  await expect(dialog.getByRole("combobox")).toHaveCount(0);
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
  await items.getByRole("button", { name: "results", exact: true }).click();
  await expect(items.getByRole("button", { name: "report.txt" })).toHaveCount(
    0,
  );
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
    if (url.pathname === "/ui-api/workspaces")
      return route.fulfill({
        json: {
          items: [
            { id: "worker", project_id: "audit", project_worktrees: true },
          ],
        },
      });
    if (url.pathname === "/ui-api/work-items")
      return route.fulfill({
        json: {
          items: [
            { id: "task_a", project_id: "audit", file_space: "worktree" },
          ],
        },
      });
    if (url.pathname === root + "/checkouts/task_a/files")
      return route.fulfill({
        json: { content: Buffer.from("# Read me").toString("base64") },
      });
    if (url.pathname === root + "/checkouts/main/files") {
      if (route.request().method() === "POST") {
        expect(route.request().postDataJSON()).toEqual({ path: "README.md" });
        return route.fulfill({
          json: { content: Buffer.from("Local edit").toString("base64") },
        });
      }
      return route.fulfill({ json: { paths: ["README.md"] } });
    }
    if (url.pathname.endsWith("/tree"))
      return route.fulfill({
        json: {
          commit,
          more: false,
          items:
            url.searchParams.get("folder") === "docs"
              ? [{ name: "guide.txt", kind: "file" }]
              : [
                  { name: "docs", kind: "folder" },
                  { name: "README.md", kind: "file" },
                  { name: "vendor", kind: "submodule" },
                ],
        },
      });
    if (url.pathname.endsWith("/file")) {
      expect(url.searchParams.get("commit")).toBe(commit);
      const guide = url.searchParams.get("folder") === "docs";
      expect(url.searchParams.get("name")).toBe(
        guide ? "guide.txt" : "README.md",
      );
      return route.fulfill({
        contentType: "application/octet-stream",
        body: guide ? "Nested guide" : "# Read me",
      });
    }
    return route.fulfill({ json: { items: [], next: "" } });
  });

  await page.goto("/app/projects/audit/files");
  const expand = page.getByRole("button", { name: "Expand Explorer" });
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expect(
    page.getByRole("list", { name: "Folder contents" }),
  ).toBeHidden();
  await expect(
    page.getByRole("region", { name: "Repository overview" }),
  ).toBeVisible();
  await expand.click();
  await page
    .getByRole("button", { name: "team/docs (office)", exact: true })
    .click();
  expect(
    (await page.getByLabel("Branch", { exact: true }).boundingBox())!.width,
  ).toBeGreaterThan(120);
  const items = page.getByRole("list", { name: "Folder contents" });
  await expect(items.getByRole("button", { name: /vendor/ })).toBeDisabled();
  await items.getByRole("button", { name: "README.md" }).click();
  await expect(
    page.getByRole("button", { name: "Back to files" }),
  ).toBeFocused();
  const preview = page.getByRole("region", { name: "File preview" });
  await expect(preview.getByRole("heading", { name: "Read me" })).toBeVisible();
  await preview.getByRole("button", { name: "Source", exact: true }).click();
  await expect(preview.getByRole("code")).toContainText("# Read me", {
    useInnerText: true,
  });
  await expect(preview.getByRole("link", { name: "Download" })).toHaveAttribute(
    "href",
    new RegExp(commit),
  );
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await preview.getByRole("button", { name: "Compare with checkout" }).click();
  const comparison = page.getByRole("dialog", {
    name: "Compare with checkout",
  });
  await expect(comparison.getByLabel("Local checkout")).toHaveValue("main");
  await expect(
    comparison
      .getByRole("region", { name: "File differences" })
      .getByRole("code"),
  ).toContainText("Local edit", { useInnerText: true });
  await comparison.getByLabel("Local checkout").selectOption("task_a");
  await expect(
    comparison.getByText("The text matches in both files."),
  ).toBeVisible();
  await comparison.getByRole("button", { name: "Close", exact: true }).click();
  await expect(
    preview.getByRole("button", { name: "Compare with checkout" }),
  ).toBeFocused();
  await expect(items).toBeHidden();
  const back = page.getByRole("button", { name: "Back to files" });
  await back.focus();
  await back.press("Enter");
  await expect(items.getByRole("button", { name: "README.md" })).toBeFocused();
  await expect(preview).toBeHidden();
  await items.getByRole("button", { name: "docs", exact: true }).click();
  await items.getByRole("button", { name: "guide.txt", exact: true }).click();
  const open = page.getByRole("navigation", { name: "Open files" });
  await expect(open.getByRole("tab")).toHaveCount(2);
  await open.getByRole("button", { name: "Compare files" }).click();
  await expect(
    page.getByRole("tabpanel", { name: "guide.txt" }).getByRole("code"),
  ).toContainText("Nested guide");
  await expect(page.getByRole("tabpanel", { name: "README.md" })).toContainText(
    "Read me",
  );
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
        json: {
          items: [
            { id: "work_a", project_id: project, title: "Build the app" },
          ],
        },
      });
    if (path.endsWith("/repository"))
      return route.fulfill({ json: { commits: [] } });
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
  const worktrees = page.getByRole("button", { name: /^Worktrees/ });
  await expect(worktrees).toHaveAttribute("aria-expanded", "false");
  await worktrees.click();
  await page.getByRole("button", { name: "Build the app" }).click();
  await items.getByRole("button", { name: "app", exact: true }).click();
  await expect(
    items.getByRole("button", { name: "app", exact: true }),
  ).toHaveAttribute("aria-expanded", "true");
  await items.getByRole("button", { name: /index.html/ }).click();
  await expect(
    page.getByLabel("File contents").getByRole("code"),
  ).toContainText("uncommitted edit", { useInnerText: true });
  await page
    .getByLabel("Repository navigation")
    .getByRole("button", { name: "Main checkout" })
    .click();
  await expect(items.getByRole("button", { name: /README.md/ })).toBeVisible();
  await expect(page.getByText("uncommitted edit")).toHaveCount(0);
});

test("managing repository links updates file locations in the explorer", async ({
  page,
}) => {
  const repository = {
    id: "forge_two",
    repository: "team/manual",
    host: "office",
  };
  let linked = false;
  await page.route("**/ui-api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: { items: [{ id: "audit", name: "Audit" }] },
      });
    if (path === "/ui-api/forge-connections")
      return route.fulfill({ json: { items: [repository] } });
    if (path === root + "/repositories") {
      if (route.request().method() === "POST") {
        const payload = route.request().postDataJSON();
        expect(payload.connection_id).toBe(repository.id);
        linked = payload.enabled;
        return route.fulfill({ json: { enabled: linked } });
      }
      return route.fulfill({ json: { items: linked ? [repository] : [] } });
    }
    if (path.endsWith("/tree"))
      return route.fulfill({ json: { commit, more: false, items: [] } });
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/projects/audit/files");
  const manage = page.getByRole("button", {
    name: "Repository settings",
  });
  await manage.click();
  const dialog = page.getByRole("dialog", {
    name: "Repository settings",
  });
  await dialog.getByRole("tab", { name: "Linked repositories" }).click();
  await dialog.getByLabel("Repository connection").selectOption(repository.id);
  await dialog
    .getByRole("button", { name: "Link repository", exact: true })
    .click();
  const unlink = dialog.getByRole("button", { name: "Unlink team/manual" });
  await expect(unlink).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page
    .getByRole("button", { name: "team/manual (office)", exact: true })
    .click();
  await expect(page.getByLabel("Folder path")).toContainText("team/manual");
  await manage.click();
  await unlink.click();
  await expect(unlink).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Project repository", exact: true }),
  ).toHaveAttribute("aria-current", "location");
});

test("a polyrepo project browses each repository, a commit diff and its remote settings", async ({
  page,
}) => {
  let origin = "https://example.org/team/web.git";
  const patch =
    "diff --git a/index.txt b/index.txt\n--- a/index.txt\n+++ b/index.txt\n@@ -1 +1 @@\n-before\n+after\n";
  await page.route("**/ui-api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: {
          items: [
            {
              id: "audit",
              name: "Audit",
              repositories: [{ name: "api" }, { name: "web" }],
            },
          ],
        },
      });
    if (path === root + "/files") {
      const cursor = new URL(route.request().url()).searchParams.get("after");
      const paths = cursor ? ["web/spec.txt"] : ["legacy.txt"];
      return route.fulfill({
        json: {
          next: cursor ? "" : "legacy.txt",
          items: paths.map((path) => ({
            name: path.split("/").pop(),
            path,
            kind: "file",
            version: "pf_one",
            size: 1,
          })),
        },
      });
    }
    if (path.endsWith("/checkouts/main/repository")) {
      const q = route.request().postDataJSON();
      if (new URL(route.request().url()).searchParams.get("view") === "graph") {
        if (q.repository !== "web")
          return route.fulfill({ json: { commits: [] } });
        const first = "b".repeat(40),
          second = "c".repeat(40);
        return route.fulfill({
          json: {
            commits: [
              {
                id: commit,
                subject: "Merge feature",
                parents: [first, second],
              },
              { id: second, subject: "Feature", parents: [first] },
              { id: first, subject: "Initial commit", parents: [] },
            ].map((item) => ({ ...item, date: "2026-11-30", author: "Sam" })),
          },
        });
      }
      if (q.files)
        return route.fulfill({ json: { paths: [q.repository + ".md"] } });
      if (q.commit) {
        expect(q.repository).toBe("web");
        expect(q.commit).toBe(commit);
        return route.fulfill({
          json: q.path ? { patch } : { paths: ["index.txt", "notes.txt"] },
        });
      }
      if (q.remote !== undefined) {
        expect(q.repository).toBe("web");
        origin = q.remote;
        return route.fulfill({ json: {} });
      }
      if (q.compare) {
        expect(q.branch).toBe("release");
        return route.fulfill({
          json: {
            ahead: 2,
            behind: 1,
            checked_at: "2026-11-30T18:00:00Z",
            remote_head: commit,
          },
        });
      }
      return route.fulfill({
        json: {
          remote: origin,
          commits: [
            {
              id: commit,
              subject: "Update " + q.repository,
              author: "Sam",
              date: "2026-11-30",
            },
          ],
        },
      });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/projects/audit/files");
  const items = page.getByRole("list", { name: "Folder contents" });
  await expect(items.getByRole("button", { name: "api.md" })).toBeVisible();
  await expect(items.getByRole("button", { name: /legacy.txt/ })).toBeVisible();
  await expect(items.getByRole("button", { name: /spec.txt/ })).toHaveCount(0);
  await page.getByRole("button", { name: "web", exact: true }).click();
  await expect(items.getByRole("button", { name: "web.md" })).toBeVisible();
  await expect(items.getByRole("button", { name: /spec.txt/ })).toBeVisible();
  await expect(items.getByRole("button", { name: /legacy.txt/ })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Commit graph", exact: true }).click();
  const graph = page.getByRole("region", { name: "Commit graph" });
  const merge = graph.getByRole("button", { name: /Merge feature/ });
  await expect(merge.locator("svg path")).toHaveCount(2);
  await page.getByRole("button", { name: "Collapse Explorer" }).click();
  await expect(page.getByLabel("Repository navigation")).toBeHidden();
  await expect(graph).toBeVisible();
  await page.getByRole("button", { name: "Expand Explorer" }).click();
  await merge.click();
  await items.getByRole("button", { name: "index.txt" }).click();
  await expect(
    page.getByRole("region", { name: "Git diff" }).getByRole("code"),
  ).toContainText("after");
  await items.getByRole("button", { name: "notes.txt" }).click();
  await page.getByRole("button", { name: "Compare files" }).click();
  for (const name of ["index.txt", "notes.txt"]) {
    const pane = page.getByRole("tabpanel", { name, exact: true });
    const heading = pane.getByRole("heading", { name, exact: true });
    await expect(heading).toBeVisible();
    await expect(
      pane.getByRole("button", { name: "Wrap lines" }),
    ).toBeVisible();
  }
  await page.getByRole("button", { name: "Repository settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Repository settings" });
  await dialog.getByLabel("Compare with remote branch").fill("release");
  await dialog.getByRole("button", { name: "Check remote" }).click();
  await expect(dialog.getByRole("status")).toContainText(
    "2 ahead and 1 behind",
  );
  await dialog
    .getByLabel("Origin URL")
    .fill("https://example.org/team/site.git");
  await dialog.getByRole("button", { name: "Save remote" }).click();
  await expect(dialog).toHaveCount(0);
  expect(origin).toBe("https://example.org/team/site.git");
});

test("service checkouts preserve a successful remote check after a failed refresh", async ({
  page,
}) => {
  const names = ["orders", "billing", "shipping", "email"];
  const checks: string[] = [];
  await page.route("**/ui-api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: {
          items: [
            {
              id: "audit",
              name: "Audit",
              repositories: names.map((name) => ({ name })),
            },
          ],
        },
      });
    if (path === root + "/checkouts/main/repository") {
      const q = route.request().postDataJSON();
      if (q.files) return route.fulfill({ json: { paths: ["README.md"] } });
      if (q.compare) {
        checks.push(q.repository);
        expect(q.branch).toBe("");
        if (checks.length > 1)
          return route.fulfill({
            status: 409,
            json: { code: "REMOTE_CHECK_FAILED" },
          });
        return route.fulfill({
          json: {
            ahead: 1,
            behind: 2,
            checked_at: "2026-12-19T10:00:00Z",
            remote_head: "b".repeat(40),
          },
        });
      }
      if (q.repository === "shipping")
        return route.fulfill({
          status: 409,
          json: { code: "REPOSITORY_CLONE_FAILED" },
        });
      return route.fulfill({
        json: {
          remote:
            q.repository === "email"
              ? ""
              : "https://example.org/team/" + q.repository + ".git",
          commits: [
            {
              id: commit,
              subject: "Start service",
              author: "Sam",
              date: "2026-12-19",
            },
          ],
        },
      });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/projects/audit/files");
  const services = page.getByRole("region", { name: "Service checkouts" });
  await expect(services.getByRole("listitem")).toHaveCount(4);
  await expect(services).toContainText("No origin available");
  await expect(services).toContainText("Checkout unavailable");
  const orders = services.getByRole("listitem").filter({ hasText: "orders" });
  await expect(orders).toContainText("No recent remote check");
  expect(checks).toEqual([]);
  const check = orders.getByRole("button", { name: "Check remote for orders" });
  await check.click();
  await expect(orders).toContainText("1 ahead and 2 behind");
  await expect(orders.locator("time")).toHaveAttribute(
    "datetime",
    "2026-12-19T10:00:00Z",
  );
  await page.getByRole("button", { name: "billing", exact: true }).click();
  await check.click();
  await expect(orders).toContainText("Unable to refresh");
  await expect(orders).toContainText("1 ahead and 2 behind");
  await expect(orders.locator("time")).toHaveAttribute(
    "datetime",
    "2026-12-19T10:00:00Z",
  );
  await expect(
    services.getByRole("listitem").filter({ hasText: "billing" }),
  ).toContainText("No recent remote check");
  expect(checks).toEqual(["orders", "orders"]);
});

test("uploading several files retries only failed files and reveals the uploaded file in the explorer", async ({
  page,
}) => {
  const written: { path: string; idempotency_key: string }[] = [];
  await page.route("**/ui-api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: { items: [{ id: "audit", name: "Audit" }] },
      });
    if (path === root + "/files" && route.request().method() === "POST") {
      const payload = route.request().postDataJSON();
      written.push(payload);
      if (payload.path === "b.txt" && written.length === 2)
        return route.fulfill({
          status: 503,
          json: { error: "Worker temporarily unavailable" },
        });
      return route.fulfill({
        json: {
          name: payload.path,
          path: payload.path,
          kind: "file",
          size: 1,
          version: "pf_" + payload.path,
        },
      });
    }
    if (path === root + "/files") {
      const paths = [...new Set(written.map((row) => row.path))];
      return route.fulfill({
        json: {
          next: "",
          items: paths.map((path) => ({
            name: path,
            path,
            kind: "file",
            version: "pf_" + path,
            size: 1,
          })),
        },
      });
    }
    if (path.includes("/file-versions/")) return route.fulfill({ body: "a" });
    if (path.endsWith("/main/files"))
      return route.fulfill({ json: { paths: [] } });
    if (path.endsWith("/repository"))
      return route.fulfill({ json: { commits: [] } });
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/projects/audit/files");
  await expect(
    page.getByRole("heading", { name: "This checkout is empty" }),
  ).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload files", exact: true }).click();
  await (
    await chooser
  ).setFiles(
    ["a", "b"].map((name) => ({
      name: name + ".txt",
      mimeType: "text/plain",
      buffer: Buffer.from(name),
    })),
  );
  const dialog = page.getByRole("dialog", { name: "Upload project files" });
  await dialog.getByRole("button", { name: "Upload 2 files" }).click();
  await expect(dialog.getByRole("status")).toHaveText("1 of 2 uploaded");
  await expect(dialog.getByLabel("Project path for a.txt")).toBeDisabled();
  await dialog.getByRole("button", { name: "Upload 1 file" }).click();
  await expect(dialog).toHaveCount(0);
  expect(written.map((row) => row.path)).toEqual(["a.txt", "b.txt", "b.txt"]);
  expect(written[2].idempotency_key).toBe(written[1].idempotency_key);
  const tree = page.getByRole("list", { name: "Folder contents" });
  await expect(tree.getByRole("button", { name: /a.txt/ })).toBeVisible();
  await expect(tree.getByRole("button", { name: /b.txt/ })).toBeVisible();
  await expect(page.getByText("Uploaded 2 files")).toBeVisible();
  await expect(
    page.getByLabel("File contents").getByRole("code"),
  ).toContainText("a", { useInnerText: true });
});

test("dropped files use the highlighted repository folder", async ({
  page,
}) => {
  const paths: string[] = [];
  await page.route("**/ui-api/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/ui-api/projects")
      return route.fulfill({
        json: { items: [{ id: "audit", name: "Audit" }] },
      });
    if (url.pathname === root + "/files") {
      if (route.request().method() === "POST") {
        const { path } = route.request().postDataJSON();
        paths.push(path);
        return route.fulfill({
          json: {
            name: path.split("/").pop(),
            path,
            kind: "file",
            version: "v" + paths.length,
            size: 1,
          },
        });
      }
      return route.fulfill({
        json: {
          items: ["reports/old.txt", ...paths].map((path, i) => ({
            name: path.split("/").pop(),
            kind: "file",
            path,
            version: "v" + i,
            size: 1,
          })),
          next: "",
        },
      });
    }
    if (url.pathname.includes("/file-versions/"))
      return route.fulfill({ body: "x" });
    return route.fulfill({ json: { items: [], paths: [], commits: [] } });
  });
  await page.goto("/app/projects/audit/files");
  const dataTransfer = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    for (const name of ["a.txt", "b.txt"])
      transfer.items.add(new File(["x"], name, { type: "text/plain" }));
    return transfer;
  });
  const explorer = page.getByRole("complementary", { name: "Explorer" });
  const repository = explorer.getByRole("button", {
    name: "Project repository",
    exact: true,
  });
  const review = page.getByRole("dialog", { name: "Upload project files" });
  await repository.dispatchEvent("drop", { dataTransfer });
  await expect(review.getByLabel("Project path for a.txt")).toHaveValue(
    "a.txt",
  );
  await review.getByRole("button", { name: "Cancel" }).click();
  const folder = explorer.getByRole("button", { name: "reports", exact: true });
  await folder.dispatchEvent("dragover", { dataTransfer });
  await expect(folder).toHaveAttribute("data-upload-hover", "");
  await folder.dispatchEvent("drop", { dataTransfer });
  await expect(page.locator("[data-upload-hover]")).toHaveCount(0);
  await expect(review.getByLabel("Project path for b.txt")).toHaveValue(
    "reports/b.txt",
  );
  await review.getByRole("button", { name: "Upload 2 files" }).click();
  await expect(review).toHaveCount(0);
  expect(paths).toEqual(["reports/a.txt", "reports/b.txt"]);
  await page
    .getByRole("region", { name: "File preview" })
    .dispatchEvent("drop", { dataTransfer });
  await expect(review.getByLabel("Project path for a.txt")).toHaveValue(
    "reports/a.txt",
  );
  await dataTransfer.dispose();
});

test("older graph selections open the correct diff and restore the graph position", async ({
  page,
}) => {
  const commits = Array.from({ length: 80 }, (_, i) => ({
    id: i.toString(16).padStart(8, "0") + "a".repeat(32),
    subject: "Revision " + i,
    author: "Sam",
    date: "2026-11-30",
    parents: [] as string[],
  }));
  commits[65].parents = [commits[66].id, commits[67].id];
  const requests: number[] = [];
  await page.route("**/ui-api/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/ui-api/projects")
      return route.fulfill({
        json: { items: [{ id: "audit", name: "Audit" }] },
      });
    if (url.pathname.endsWith("/checkouts/main/files"))
      return route.fulfill({ json: { paths: ["README.md", "src/index.txt"] } });
    if (url.pathname.endsWith("/checkouts/main/repository")) {
      const q = route.request().postDataJSON();
      if (url.searchParams.get("view") === "graph") {
        requests.push(q.offset);
        return route.fulfill({
          json: {
            commits: commits.slice(q.offset, q.offset + 40),
            more: q.offset === 0,
          },
        });
      }
      const selected = commits.find((c) => c.id === q.commit);
      if (selected)
        return route.fulfill({
          json: q.path
            ? { patch: "@@ -1 +1 @@\n-before\n+" + selected.subject + "\n" }
            : { paths: ["src/index.txt"] },
        });
    }
    return route.fulfill({ json: { items: [], paths: [] } });
  });
  await page.goto("/app/projects/audit/files");
  const graph = page.getByRole("region", { name: "Commit graph" });
  const explorer = page.getByRole("complementary", { name: "Explorer" });
  const repository = explorer.getByRole("button", {
    name: "Project repository",
    exact: true,
  });
  const worktrees = explorer.getByRole("button", { name: /^Worktrees/ });
  const commitsToggle = explorer.getByRole("button", {
    name: "Commits",
    exact: true,
  });
  const graphButton = explorer.getByRole("button", {
    name: "Commit graph",
    exact: true,
  });
  await repository.click();
  await expect(worktrees).toHaveAttribute("aria-expanded", "false");
  await expect(commitsToggle).toHaveAttribute("aria-expanded", "false");
  await commitsToggle.click();
  const stream = explorer.locator(".commit-stream");
  const older = explorer.getByRole("button", { name: "Older", exact: true });
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 720 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(older).toBeInViewport({ ratio: 1 });
    const list = (await stream.boundingBox())!;
    const pager = (await older.boundingBox())!;
    expect(list.y + list.height).toBeCloseTo(pager.y, 0);
    expect(viewport.height - pager.y - pager.height).toBeLessThan(8);
    await stream.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(
      stream.getByRole("button", { name: /Revision 39/ }),
    ).toBeInViewport({ ratio: 1 });
    await expect(commitsToggle).toBeInViewport({ ratio: 1 });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await worktrees.click();
  await commitsToggle.click();
  const rootBox = (await repository.boundingBox())!;
  const worktreesBox = (await worktrees.boundingBox())!;
  expect(worktreesBox.y - (rootBox.y + rootBox.height)).toBeLessThan(16);
  const commitsBox = (await commitsToggle.boundingBox())!;
  const graphBox = (await graphButton.boundingBox())!;
  expect(graphBox.x).toBeGreaterThanOrEqual(commitsBox.x + commitsBox.width);
  expect(graphBox.y + graphBox.height / 2).toBeCloseTo(
    commitsBox.y + commitsBox.height / 2,
    0,
  );
  await commitsToggle.press("Tab");
  await expect(graphButton).toBeFocused();
  await graphButton.press("Enter");
  await expect(graphButton).toHaveAttribute("aria-pressed", "true");
  await expect(commitsToggle).toHaveAttribute("aria-expanded", "false");
  await commitsToggle.click();
  await graph.getByRole("button", { name: "Load older commits" }).click();
  const target = graph.getByRole("button", { name: /Revision 65 / });
  await target.click();
  const selected = page.locator(".commit-row[aria-current]");
  await expect(selected).toContainText("Revision 65");
  await expect(selected).toBeInViewport({ ratio: 1 });
  await expect(page.getByLabel("Git diff").getByRole("code")).toContainText(
    "Revision 65",
  );
  const backToGraph = page.getByRole("button", {
    name: "Back to graph",
    exact: true,
  });
  const backToFiles = page.getByRole("button", {
    name: "Back to files",
    exact: true,
  });
  await expect(backToGraph).toBeVisible();
  await expect(backToFiles).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  const bar = page.getByRole("navigation", { name: "Open files" });
  const tab = bar.getByRole("tab", { name: "src/index.txt" });
  const wrap = bar.getByRole("button", { name: "Wrap lines" });
  await expect(bar).toContainText("+1");
  await wrap.click();
  await expect(wrap).toHaveAttribute("aria-pressed", "true");
  const tabBox = (await tab.boundingBox())!;
  const wrapBox = (await wrap.boundingBox())!;
  expect(wrapBox.y + wrapBox.height / 2).toBeCloseTo(
    tabBox.y + tabBox.height / 2,
    0,
  );
  await page
    .getByRole("button", { name: "Changed files", exact: true })
    .click();
  await backToGraph.click();
  await expect(graph.locator("li")).toHaveCount(80);
  await expect(target).toBeFocused();
  await expect(target).toBeInViewport();
  await expect(target).toHaveAttribute("aria-current", "location");
  expect(requests).toEqual([0, 40]);

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(target).toHaveAccessibleName(/Merge of 2 parents/);
    expect(
      await page.evaluate(() => document.documentElement.scrollHeight),
    ).toBe(844);
    await target.hover();
    await page.mouse.wheel(0, 4000);
    await expect(
      graph.getByRole("button", { name: /Revision 79 / }),
    ).toBeInViewport({ ratio: 1 });
    await page.mouse.wheel(0, 4000);
    await expect(
      graph.getByRole("heading", { name: "Commit graph" }),
    ).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  }
  await backToFiles.click();
  await expect(
    explorer.getByRole("button", { name: "README.md", exact: true }),
  ).toBeVisible();
  await explorer.getByRole("button", { name: /Revision 65 / }).click();
  await expect(backToGraph).toHaveCount(0);
  await backToFiles.click();
  await expect(
    explorer.getByRole("button", { name: "README.md", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Git diff")).toHaveCount(0);
});

test("checkout SVGs open as images and large files download in full", async ({
  page,
}) => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>';
  const large =
    "A".repeat(128 * 1024 - 1) + "📁SECOND" + "B".repeat(1024 * 1024) + "END";
  await page.route("**/ui-api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: { items: [{ id: "audit", name: "Audit" }] },
      });
    if (path === root + "/checkouts/main/files") {
      if (route.request().method() === "GET")
        return route.fulfill({ json: { paths: ["circle.SVG", "long.txt"] } });
      const { path: name } = route.request().postDataJSON();
      return route.fulfill({
        json: {
          path: name,
          content: Buffer.from(name === "circle.SVG" ? svg : large).toString(
            "base64",
          ),
        },
      });
    }
    return route.fulfill({ json: { items: [], commits: [] } });
  });
  await page.goto("/app/projects/audit/files");
  const tree = page.getByRole("list", { name: "Folder contents" });
  const preview = page.getByRole("region", { name: "File preview" });
  await tree.getByRole("button", { name: "circle.SVG" }).click();
  const image = preview.getByRole("img", { name: "circle.SVG" });
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((el) => (el as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  await preview.getByRole("button", { name: "Source", exact: true }).click();
  await expect(preview.getByRole("code")).toContainText("viewBox");
  await preview.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(image).toBeVisible();
  await tree.getByRole("button", { name: "long.txt" }).click();
  const sections = preview.getByRole("navigation", { name: "Source sections" });
  await expect(sections).toContainText("Section 1 of 10");
  await sections.getByRole("button", { name: "Next" }).click();
  await expect(preview.getByRole("code")).toContainText("📁SECOND");
  for (let section = 2; section < 10; section++) {
    await sections.getByRole("button", { name: "Next" }).click();
  }
  await expect(preview.getByRole("code")).toContainText("END");
  await expect(sections.getByRole("button", { name: "Next" })).toBeDisabled();
  await sections.getByRole("button", { name: "Previous" }).click();
  await expect(sections).toContainText("Section 9 of 10");
  const download = preview.getByRole("link", { name: "Download" });
  const nextDownload = page.waitForEvent("download");
  await download.click();
  const saved = await nextDownload;
  expect(saved.suggestedFilename()).toBe("long.txt");
  const savedPath = await saved.path();
  expect(savedPath).toBeTruthy();
  expect((await readFile(savedPath!)).equals(Buffer.from(large))).toBe(true);
});

test("opened files keep distinct tabs and can be read side by side", async ({
  page,
}) => {
  const files = ["api/config.txt", "web/config.txt", "notes.txt"];
  await page.route("**/ui-api/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/ui-api/projects")
      return route.fulfill({
        json: { items: [{ id: "audit", name: "Audit" }] },
      });
    if (url.pathname === root + "/checkouts/main/files") {
      if (route.request().method() === "GET")
        return route.fulfill({ json: { paths: files } });
      const { path } = route.request().postDataJSON();
      return route.fulfill({
        json: {
          path,
          content: Buffer.from("Contents of " + path).toString("base64"),
        },
      });
    }
    return route.fulfill({ json: { items: [], commits: [] } });
  });
  await page.goto("/app/projects/audit/files");
  const tree = page.getByRole("list", { name: "Folder contents" });
  const strip = page.getByRole("navigation", { name: "Open files" });
  const filter = page.getByRole("textbox", { name: "Filter repository files" });
  await filter.fill("config");
  for (const path of files.slice(0, 2))
    await tree.getByTitle(path, { exact: true }).click();
  await tree.getByTitle(files[1], { exact: true }).click();
  await expect(
    strip.getByRole("button", { name: "Close web/config.txt", exact: true }),
  ).toHaveCount(1);
  await strip.getByRole("button", { name: "Compare files" }).click();
  const panes = page.getByRole("region", { name: "File preview", exact: true });
  await expect(panes.nth(0).getByRole("code")).toContainText(
    "Contents of web/config.txt",
  );
  await expect(panes.nth(1).getByRole("code")).toContainText(
    "Contents of api/config.txt",
  );
  const left = (await panes.nth(0).boundingBox())!,
    right = (await panes.nth(1).boundingBox())!;
  expect(right.x).toBeGreaterThanOrEqual(left.x + left.width);
  await filter.fill("notes");
  await tree.getByTitle("notes.txt", { exact: true }).click();
  await strip
    .getByRole("combobox", { name: "Compare with file" })
    .selectOption("web/config.txt");
  await expect(panes.nth(1).getByRole("code")).toContainText(
    "Contents of web/config.txt",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  const top = (await panes.nth(0).boundingBox())!,
    bottom = (await panes.nth(1).boundingBox())!;
  expect(bottom.y).toBeGreaterThanOrEqual(top.y + top.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  await strip.getByRole("button", { name: "Close web/config.txt" }).click();
  await expect(panes).toHaveCount(1);
  await strip.getByRole("button", { name: "Close notes.txt" }).click();
  await expect(panes.getByRole("code")).toContainText(
    "Contents of api/config.txt",
  );
  await strip.getByRole("button", { name: "Close config.txt" }).click();
  await expect(strip).toHaveCount(0);
  await expect(filter).toBeVisible();
});

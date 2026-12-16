import { test, expect } from "@playwright/test";

test("renames a project, preserves a failed draft, and redirects older Hermes settings links", async ({
  page,
}) => {
  let name = "Original";
  let fail = true;
  const requests: string[] = [];
  await page.route("**/dashboard-api/**", (r) => r.fulfill({ json: {} }));
  await page.route("**/ui-api/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    requests.push(path);
    if (path === "/ui-api/projects")
      return r.fulfill({ json: { items: [{ id: "project_one", name }] } });
    if (path.endsWith("/rename")) {
      if (fail) {
        fail = false;
        return r.fulfill({
          status: 503,
          json: { code: "STORAGE_UNAVAILABLE" },
        });
      }
      name = r.request().postDataJSON().name;
      return r.fulfill({ json: { id: "project_one", name } });
    }
    if (path.endsWith("/hermes"))
      return r.fulfill({ status: 503, json: { code: "STORAGE_UNAVAILABLE" } });
    return r.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/projects/project_one/settings");
  for (const title of [
    "Project details",
    "Project members",
    "Delete project",
  ]) {
    await expect(page.getByRole("region", { name: title })).toHaveClass(
      "settings-panel",
    );
  }
  await page.getByLabel("Project name", { exact: true }).fill(" ");
  await expect(page.getByRole("button", { name: "Save name" })).toBeDisabled();
  await page
    .getByLabel("Project name", { exact: true })
    .fill("Renamed project");
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByLabel("Project name", { exact: true })).toHaveValue(
    "Renamed project",
  );
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(page.getByRole("status")).toHaveText("Project renamed.");
  await expect(
    page.getByRole("button", { name: "Switch project: Renamed project" }),
  ).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Project name", { exact: true })).toHaveValue(
    "Renamed project",
  );
  await expect(
    page.getByRole("tab", { name: "Hermes", exact: true }),
  ).toHaveCount(0);
  expect(requests).not.toContain("/ui-api/projects/project_one/hermes");
  for (const path of [
    "settings?tab=hermes",
    "hermes",
    "assistant?tab=hermes",
  ]) {
    await page.goto(`/app/projects/project_one/${path}`);
    await expect(page).toHaveURL(/workspaces\?tab=hermes$/);
    await expect(page.getByRole("tab", { name: "Hermes" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByRole("heading", { name: "Agents" })).toBeVisible();
    await expect(page.getByRole("alert")).toBeVisible();
  }
  expect(requests).toContain("/ui-api/projects/project_one/hermes");
});

test("keeps namespace details together on desktop and mobile", async ({
  page,
}) => {
  const namespace = "hm-prj-e9c7a1a676856c580c62ecb9ad0a2523";
  await page.route("**/dashboard-api/**", (r) => r.fulfill({ json: {} }));
  await page.route("**/ui-api/**", (r) =>
    r.fulfill({
      json: {
        items:
          new URL(r.request().url()).pathname === "/ui-api/projects"
            ? [
                {
                  id: "project_one",
                  name: "Original",
                  deployment_namespace: namespace,
                  namespace_ready: true,
                },
              ]
            : [],
      },
    }),
  );
  await page.goto("/app/projects/project_one/settings");
  const label = page.getByText("Application namespace", { exact: true });
  const id = page.getByText(namespace, { exact: true });
  const status = page.getByText("Ready for application deployments.", {
    exact: false,
  });
  await expect(status).toBeVisible();
  const desktopId = (await id.boundingBox())!;
  const desktopStatus = (await status.boundingBox())!;
  expect(desktopStatus.x).toBe(desktopId.x);
  expect(desktopStatus.y).toBeGreaterThan(desktopId.y);
  expect(desktopStatus.height).toBeLessThanOrEqual(24);

  await page.setViewportSize({ width: 375, height: 812 });
  const mobileLabel = (await label.boundingBox())!;
  const mobileId = (await id.boundingBox())!;
  expect(mobileId.x).toBe(mobileLabel.x);
  expect(mobileId.y).toBeGreaterThan(mobileLabel.y);
  expect(mobileId.x + mobileId.width).toBeLessThanOrEqual(375);
});

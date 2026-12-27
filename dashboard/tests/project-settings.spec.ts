import { test, expect } from "@playwright/test";

test("renames a project and preserves a failed draft", async ({ page }) => {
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

test("review policy requires explicit admin save and refreshes after a conflicting change", async ({
  page,
}) => {
  const writes: unknown[] = [];
  let policy = "";
  let reads = 0;
  let admin = true;
  let conflict = false;
  const project = () => ({
    id: "project_one",
    name: "City Bikes",
    review_policy: policy || undefined,
  });
  await page.route("**/auth/session", (r) =>
    r.fulfill({
      json: {
        status: "authenticated",
        user: { id: "sam", name: "Sam", email: "sam@example.org" },
      },
    }),
  );
  await page.route("**/dashboard-api/**", (r) => r.fulfill({ json: {} }));
  await page.route("**/ui-api/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === "/ui-api/projects") {
      reads++;
      return r.fulfill({ json: { items: [project()] } });
    }
    if (path.endsWith("/members"))
      return r.fulfill({
        json: { can_manage: admin, user_id: "sam", items: [] },
      });
    if (path === "/ui-api/projects/project_one/review-policy") {
      const body = r.request().postDataJSON();
      writes.push(body);
      if (conflict) {
        conflict = false;
        policy = "ci";
        return r.fulfill({
          status: 409,
          json: { code: "REVIEW_POLICY_CHANGED" },
        });
      }
      policy = body.policy;
      return r.fulfill({ json: project() });
    }
    return r.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/projects/project_one/settings");
  const section = page.getByRole("region", { name: "Project review policy" });
  const control = section.getByRole("combobox", {
    name: "Project review policy",
  });
  const save = section.getByRole("button", { name: "Save policy" });
  await expect(control.locator("option")).toHaveText([
    "Local review",
    "GitHub or GitLab review",
  ]);
  await expect(control).toHaveValue("");
  await expect(section).toContainText("Linked CI checks are informational");
  await expect(save).toBeDisabled();
  await control.selectOption("provider");
  await expect(section).toContainText(
    "disables local approval and integration",
  );
  expect(writes).toEqual([]);
  const before = reads;
  await save.press("Enter");
  await expect(section.getByRole("status")).toHaveText("Review policy saved.");
  expect(reads).toBeGreaterThan(before);
  expect(writes).toEqual([{ policy: "provider", previous: "" }]);
  await expect(save).toBeDisabled();

  conflict = true;
  await control.selectOption("");
  await save.click();
  await expect(section.getByRole("alert")).toBeVisible();
  await expect(control).toHaveValue("");
  await expect(section).toContainText("Linked CI checks are informational");
  await expect(save).toBeDisabled();
  await page.setViewportSize({ width: 320, height: 740 });
  expect(
    await section.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  await control.selectOption("provider");
  await save.click();
  await expect(section.getByRole("status")).toHaveText("Review policy saved.");
  await control.selectOption("");
  await save.click();
  await expect(section.getByRole("status")).toHaveText("Review policy saved.");
  expect(writes.slice(1)).toEqual([
    { policy: "", previous: "provider" },
    { policy: "provider", previous: "ci" },
    { policy: "", previous: "provider" },
  ]);

  admin = false;
  await page.reload();
  await expect(page.getByText(/Only project administrators/)).toBeVisible();
  await expect(section).toHaveCount(0);
});

test("review priorities keep the repository and directory boundary on save and removal", async ({
  page,
}) => {
  const project = {
    id: "project_one",
    name: "City Bikes",
    repositories: [{ name: "web" }, { name: "api" }],
    review_priorities: [] as { repo: string; path: string; priority: number }[],
  };
  await page.route("**/dashboard-api/**", (r) => r.fulfill({ json: {} }));
  await page.route("**/ui-api/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === "/ui-api/projects")
      return r.fulfill({ json: { items: [project] } });
    if (path.endsWith("/members"))
      return r.fulfill({
        json: { can_manage: true, user_id: "sam", items: [] },
      });
    if (path.endsWith("/review-priorities")) {
      const body = r.request().postDataJSON();
      expect(body.previous).toEqual(project.review_priorities);
      project.review_priorities = body.rules;
      return r.fulfill({ json: project });
    }
    return r.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/projects/project_one/settings");
  const priorities = page.getByRole("region", { name: "Review priorities" });
  await priorities.getByLabel("Repository").selectOption("api");
  await priorities.getByLabel("File or directory").fill("payments/");
  await priorities.getByLabel("Minimum rating").selectOption("4");
  await priorities.getByRole("button", { name: "Add priority" }).click();
  const remove = priorities.getByRole("button", {
    name: "Remove priority for api/payments/",
  });
  await expect(remove).toBeVisible();
  expect(project.review_priorities).toEqual([
    { repo: "api", path: "payments/", priority: 4 },
  ]);
  await page.reload();
  await expect(priorities).toContainText("4/5");
  await remove.click();
  await expect(remove).toHaveCount(0);
  expect(project.review_priorities).toEqual([]);
});

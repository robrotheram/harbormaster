import { mockSession } from "./session";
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
  for (const title of ["Project details", "Project actions"]) {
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

test("keeps deployment details optional and setup recovery visible", async ({
  page,
}) => {
  const project = {
    id: "project_one",
    name: "Original",
    deployment_namespace: "hm-prj-e9c7a1a676856c580c62ecb9ad0a2523",
    namespace_ready: false,
  };
  await page.route("**/dashboard-api/**", (r) => r.fulfill({ json: {} }));
  await page.route("**/ui-api/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === "/ui-api/projects")
      return r.fulfill({ json: { items: [project] } });
    if (path === "/ui-api/projects/project_one/namespace") {
      expect(r.request().method()).toBe("POST");
      project.namespace_ready = true;
      return r.fulfill({ json: project });
    }
    return r.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/projects/project_one/settings");
  const summary = page
    .locator("summary")
    .filter({ hasText: "App deployments" });
  const id = page.getByText(project.deployment_namespace, { exact: true });
  const retry = page.getByRole("button", { name: "Retry deployment setup" });
  await expect(summary).toContainText("Setup incomplete");
  await expect(id).toBeHidden();
  await retry.press("Enter");
  await expect(summary).toContainText("Setup complete");
  await expect(retry).toHaveCount(0);
  await expect(id).toBeHidden();
  await summary.press("Enter");
  await expect(page.getByText(/Kubernetes groups this project/)).toBeVisible();
  await expect(id).toBeVisible();
  await page.setViewportSize({ width: 320, height: 740 });
  const mobileId = (await id.boundingBox())!;
  expect(mobileId.x + mobileId.width).toBeLessThanOrEqual(320);
  await summary.press("Space");
  await expect(id).toBeHidden();

  project.namespace_ready = false;
  await mockSession(page, { id: "sam", name: "Sam", email: "sam@example.org" });
  await page.reload();
  await expect(
    page.getByText(/Ask a platform administrator to finish setup/),
  ).toBeVisible();
  await expect(retry).toHaveCount(0);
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
  await mockSession(page, { id: "sam", name: "Sam", email: "sam@example.org" });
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
  const section = page.getByRole("region", { name: "Review policy" });
  const ci = section.getByRole("checkbox", {
    name: "Wait for CI builds to pass",
  });
  const provider = section.getByRole("checkbox", {
    name: "Review and merge on GitHub or GitLab",
  });
  const save = section.getByRole("button", { name: "Save policy" });
  await expect(section.getByRole("combobox")).toHaveCount(0);
  await expect(ci).not.toBeChecked();
  await expect(provider).not.toBeChecked();
  await expect(save).toBeDisabled();
  await ci.press("Space");
  await expect(ci).toBeChecked();
  expect(writes).toEqual([]);
  const before = reads;
  await save.press("Enter");
  await expect(section.getByRole("status")).toHaveText("Review policy saved.");
  expect(reads).toBeGreaterThan(before);
  expect(writes).toEqual([{ policy: "require_ci", previous: "" }]);
  await expect(save).toBeDisabled();
  await page.reload();
  await expect(ci).toBeChecked();
  conflict = true;
  await ci.uncheck();
  await save.click();
  await expect(section.getByRole("alert")).toBeVisible();
  await expect(ci).not.toBeChecked();
  await expect(save).toBeDisabled();
  await page.setViewportSize({ width: 320, height: 740 });
  expect(
    await section.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  await provider.check();
  await expect(ci).toBeDisabled();
  await save.click();
  await expect(section.getByRole("status")).toHaveText("Review policy saved.");
  await provider.uncheck();
  await expect(ci).toBeEnabled();
  await save.click();
  await expect(section.getByRole("status")).toHaveText("Review policy saved.");
  expect(writes.slice(1)).toEqual([
    { policy: "", previous: "require_ci" },
    { policy: "provider", previous: "ci" },
    { policy: "", previous: "provider" },
  ]);

  admin = false;
  await page.reload();
  await expect(page.getByText(/Only project administrators/)).toBeVisible();
  await expect(section).toHaveCount(0);
});

test("project-wide ratings preserve existing path priorities until removed", async ({
  page,
}) => {
  const project = {
    id: "project_one",
    name: "City Bikes",
    repositories: [{ name: "web" }, { name: "api" }],
    review_priorities: [{ repo: "api", path: "payments/", priority: 5 }],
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
  await expect(priorities.getByLabel("Repository")).toHaveCount(0);
  await expect(priorities.getByLabel("File or directory")).toHaveCount(0);
  const rating = priorities.getByLabel("Minimum rating");
  const save = priorities.getByRole("button", { name: "Save rating" });
  await expect(rating).toHaveValue("0");
  await expect(save).toBeDisabled();
  await rating.selectOption("4");
  await save.click();
  await expect(priorities.getByRole("status")).toBeVisible();
  expect(project.review_priorities).toEqual([
    { repo: "api", path: "payments/", priority: 5 },
    { repo: "", path: ".", priority: 4 },
  ]);
  await page.reload();
  await expect(rating).toHaveValue("4");
  const remove = priorities.getByRole("button", {
    name: "Remove priority for api/payments/",
  });
  await remove.press("Enter");
  await expect(remove).toHaveCount(0);
  expect(project.review_priorities).toEqual([
    { repo: "", path: ".", priority: 4 },
  ]);
  await rating.selectOption("0");
  await save.click();
  await expect(priorities.getByRole("status")).toBeVisible();
  expect(project.review_priorities).toEqual([]);
});

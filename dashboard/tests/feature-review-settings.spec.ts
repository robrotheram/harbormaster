import { expect, test } from "@playwright/test";
import type { Feature } from "../src/features/delivery/feature-api";

test("show advisory CI locally, then configure a provider review and record the verified merge", async ({
  page,
  context,
}) => {
  const now = new Date().toISOString();
  const branch = "release/2.5",
    tree = "a".repeat(40),
    landed = "b".repeat(40);
  const source = { name: "fix/bikes", commit: "c".repeat(40) };
  const target = { name: branch, commit: "d".repeat(40) };
  const link = { connection_id: "office", number: 82 };
  let provider = false;
  const feature: Feature = {
    id: "feature_one",
    project_id: "A",
    owner: "sam",
    revision: 1,
    brief: 1,
    stage: "building",
    title: "Reserve the last bike",
    example: "Only one rider gets the bike.",
    risk: "local",
    services: ["api"],
    test_services: [],
    contracts: [],
    work_ids: ["work_one"],
    reviews: { api: link },
    updated_at: now,
    history: [],
  };
  const service = {
    name: "api",
    tree,
    digest: "sha256:" + "e".repeat(64),
    url: "https://build.example/api",
  };
  const build = {
    app_url: "https://build.example/app",
    expires_at: new Date(Date.now() + 3600000).toISOString(),
    services: [service],
  };
  const actions: string[] = [];
  await context.route("https://build.example/**", (r) =>
    r.fulfill({ body: "Test deployment" }),
  );
  await page.route("**/auth/session", (r) =>
    r.fulfill({
      json: {
        status: "authenticated",
        user: { id: "sam", name: "Sam", email: "sam@example.org" },
      },
    }),
  );
  await page.route("**/dashboard-api/**", (r) => r.fulfill({ json: {} }));
  await page.route("**/ui-api/**", async (r) => {
    const req = r.request();
    const { pathname: path, search } = new URL(req.url());
    const reply = (json: unknown) => r.fulfill({ json });
    if (path === "/ui-api/projects")
      return reply({
        items: [{ id: "A", name: "Bikes", repositories: [{ name: "api" }] }],
      });
    if (path.endsWith("/members"))
      return reply({
        user_id: "sam",
        can_manage: provider,
        items: [
          {
            user_id: "sam",
            status: "active",
            role: provider ? "admin" : "member",
          },
        ],
      });
    if (path.endsWith("/repositories"))
      return reply({
        items: [{ id: "office", host: "GitLab", repository: "team/api" }],
      });
    if (path.endsWith("/board"))
      return reply({
        items: [
          {
            id: "work_one",
            project_id: "A",
            number: 1,
            title: "Reserve",
            stage: "review",
            revision: 1,
            priority: "normal",
            dependencies: [],
            work: {
              id: "work_one",
              project_id: "A",
              kind: "software",
              file_space: "worktree",
              controller_id: "jo",
              latest_attempt_id: "attempt_one",
              state:
                feature.stage === "integrated"
                  ? "completed"
                  : "awaiting_review",
              created_at: now,
              updated_at: now,
            },
          },
        ],
      });
    if (path.endsWith("/features")) {
      if (req.method() === "GET")
        return reply({
          review_policy: provider ? "provider" : "ci",
          items: [feature],
        });
      const data = req.postDataJSON();
      expect(data).toMatchObject({
        id: feature.id,
        revision: feature.revision,
      });
      actions.push(data.action);
      if (data.action === "review_settings") {
        expect(data.targets).toEqual({ api: branch });
        expect(data.reviews).toEqual({ api: link });
        feature.targets = data.targets;
        feature.reviews = data.reviews;
        feature.review_links_confirmed = true;
      } else if (data.action === "ready") {
        feature.stage = "testing";
        feature.snapshot = {
          number: 1,
          brief: 1,
          versions: { work_one: "v1" },
          attempts: { work_one: "attempt_one" },
          test_plan: data.note,
          repositories: [
            {
              name: "api",
              tree,
              target: target.commit,
              branch,
              source_head: source.commit,
              changed: true,
            },
          ],
        };
      } else if (data.action === "accept") feature.stage = "accepted";
      else {
        expect(data.action).toBe("provider_integration");
        expect(data.note).toContain("Roll back");
        feature.stage = "integrated";
        feature.snapshot!.landed = { api: landed };
      }
      feature.revision++;
      return reply(feature);
    }
    if (path.endsWith("/feature_one/reviews")) {
      const merged = ["accepted", "integrated"].includes(feature.stage);
      return reply({
        revision: feature.revision,
        items: [
          {
            name: "api",
            link,
            match: merged
              ? "merged"
              : feature.snapshot
                ? "matched"
                : "no_candidate",
            review: {
              provider: "gitlab",
              number: 82,
              title: "Lock the bike",
              url: "https://gitlab.example/team/api/-/merge_requests/82",
              state: merged ? "merged" : "open",
              merge_commit: merged ? landed : undefined,
              source,
              target,
              draft: false,
              ci: provider ? "passed" : "failed",
              checks: [
                {
                  name: "Pipeline",
                  commit: source.commit,
                  state: provider ? "passed" : "failed",
                },
              ],
            },
          },
        ],
      });
    }
    if (path.endsWith("/feature_one/build")) {
      actions.push(req.method());
      if (req.method() === "GET") {
        expect(search).toBe("?candidate=1");
        return reply(feature.snapshot!.build);
      }
      expect(req.postDataJSON()).toEqual({
        ...build,
        candidate: 1,
        revision: feature.revision,
      });
      feature.snapshot!.build = { ...build, actor: "sam", at: now };
      feature.revision++;
      return reply(feature);
    }
    return reply({ items: [] });
  });
  await page.goto("/app/projects/A/team?feature=feature_one");
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  async function layout() {
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 820 });
      await expect
        .poll(() =>
          dialog
            .locator(".feature-scroll")
            .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        )
        .toBe(true);
    }
  }
  async function record(
    open: string,
    label: RegExp,
    note: string,
    submit: string,
  ) {
    await button(open).click();
    await dialog.getByLabel(label).fill(note);
    await button(submit).click();
  }
  await expect(dialog.getByText("Local integration")).toBeVisible();
  await expect(dialog.getByText(/Source CI failed/)).toBeVisible();
  await expect(dialog.getByText(/must confirm the linked/)).toHaveCount(0);
  await button("Link review").press("Enter");
  await expect(dialog.getByLabel("Review number for api")).toHaveValue("82");
  await expect(dialog.getByLabel("Target branch for api")).toHaveCount(0);
  expect(actions).toEqual([]);

  provider = true;
  await page.reload();
  await expect(
    dialog.getByText("Review and merge on GitHub or GitLab"),
  ).toBeVisible();
  await expect(dialog.getByText(/must confirm the linked/)).toBeVisible();
  await button("CI & targets").click();
  await expect(button("Confirm review links")).toBeEnabled();
  await dialog.getByLabel("Target branch for api").fill(branch);
  await dialog.getByLabel("Review repository for api").selectOption("office");
  await dialog.getByLabel("Review number for api").fill("82");
  await expect(
    dialog.getByText(/Remote requests keep their current targets/),
  ).toBeVisible();
  await layout();
  await button("Change targets").click();
  await expect(dialog.getByRole("link", { name: /GitLab !82/ })).toBeVisible();
  await record(
    "Ready to test",
    /How should the tester/,
    "Race two riders.",
    "Ready to test",
  );
  await dialog.getByText("Attach a test build").click();
  const input = dialog.getByLabel("Build record from CI");
  expect(JSON.parse(await input.inputValue())).toMatchObject({
    candidate: 1,
    services: [{ name: "api", tree }],
  });
  await input.fill(JSON.stringify({ ...build, candidate: 1 }));
  await button("Attach build").click();
  await expect(
    dialog.getByText("Build record matches the candidate"),
  ).toBeVisible();
  await dialog.getByText("Deployment details").click();
  await layout();
  for (const [name, url] of [
    ["Try app", build.app_url],
    ["Test api", service.url],
  ]) {
    const popup = context.waitForEvent("page");
    await button(name).click();
    const tab = await popup;
    await expect(tab).toHaveURL(url);
    await expect(tab.getByText("Test deployment")).toBeVisible();
    await tab.close();
  }
  await record(
    "Record test result",
    /What did you observe/,
    "One reservation.",
    "Confirm behavior",
  );
  await expect(dialog.getByText("Merged", { exact: true })).toBeVisible();
  await expect(button("Confirm integration")).toHaveCount(0);
  await record(
    "Record provider merges",
    /Confirm that all linked/,
    "Roll back with the previous image.",
    "Verify provider merges",
  );
  await expect(dialog.getByText("Verified provider merges")).toBeVisible();
  await expect(
    dialog.getByText(landed.slice(0, 12), { exact: true }),
  ).toBeVisible();
  await expect(button("Record release")).toBeVisible();
  expect(actions).toEqual([
    "review_settings",
    "ready",
    "POST",
    "GET",
    "GET",
    "accept",
    "provider_integration",
  ]);
});

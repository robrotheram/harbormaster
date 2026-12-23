import { expect, test } from "@playwright/test";
import type { Feature } from "../src/features/delivery/feature-api";

test("a tester compares linked requests, checks the tested commit and refreshes partial results", async ({
  page,
}) => {
  const source = { name: "fix/reservation", commit: "a".repeat(40) };
  const target = { name: "release/2.5", commit: "b".repeat(40) };
  const merge = "c".repeat(40);
  const links = {
    api: { connection_id: "office", number: 82 },
    web: { connection_id: "cloud", number: 317 },
  };
  const feature: Feature = {
    project_id: "A",
    id: "feature_one",
    stage: "testing",
    owner: "lee",
    reviewer: "sam",
    revision: 4,
    brief: 1,
    title: "Reserve the last bike",
    example: "Only one rider gets a reservation.",
    risk: "shared",
    services: ["api", "web"],
    test_services: [],
    contracts: [],
    history: [],
    work_ids: [],
    updated_at: new Date().toISOString(),
    reviews: links,
    snapshot: {
      number: 2,
      brief: 1,
      versions: {},
      attempts: {},
      test_plan: "Send two requests.",
      repositories: ["api", "web"].map((name) => ({
        name,
        tree: "d".repeat(40),
        target: target.commit,
        branch: target.name,
        source_head: source.commit,
        changed: true,
      })),
    },
  };
  const api = {
    name: "api",
    link: links.api,
    match: "merged",
    review: {
      provider: "gitlab",
      number: 82,
      state: "merged",
      draft: false,
      merge_commit: merge,
      url: "https://gitlab.example/team/api/-/merge_requests/82",
      title: "Lock the last bike",
      source,
      target,
      ci: "unavailable",
      checks: [
        {
          name: "Pipeline",
          state: "passed",
          commit: merge,
          url: "https://gitlab.example/team/api/-/pipelines/73",
        },
      ],
    },
  };
  const web = {
    name: "web",
    link: links.web,
    match: "target_changed",
    review: {
      provider: "github",
      number: 317,
      state: "open",
      draft: false,
      url: "https://github.com/team/web/pull/317",
      title: "Show sold out",
      source,
      target: { ...target, name: "main" },
      ci: "failed",
      checks: [
        {
          name: "Browser",
          state: "failed",
          commit: source.commit,
          url: "https://github.com/team/web/runs/242",
        },
      ],
    },
  };
  let calls = 0;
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
    const path = new URL(r.request().url()).pathname;
    const reply = (json: unknown) => r.fulfill({ json });
    if (path === "/ui-api/projects")
      return reply({ items: [{ id: "A", name: "Bikes" }] });
    if (path.endsWith("/members"))
      return reply({
        user_id: "sam",
        can_manage: false,
        items: [{ user_id: "sam", status: "active", role: "member" }],
      });
    if (path.endsWith("/features")) return reply({ items: [feature] });
    if (path === "/ui-api/projects/A/features/feature_one/reviews") {
      expect(r.request().method()).toBe("GET");
      calls++;
      if (calls === 2)
        return reply({
          revision: 4,
          items: [
            api,
            {
              name: "web",
              link: links.web,
              match: "unavailable",
              url: web.review.url,
            },
          ],
        });
      if (calls === 3) return reply({ revision: 5, items: [api, web] });
      if (calls === 4)
        return r.fulfill({ status: 403, json: { code: "FORBIDDEN" } });
      return reply({ revision: 4, items: [api, web] });
    }
    return reply({ items: [] });
  });
  await page.goto("/app/projects/A/team?feature=feature_one");
  const panel = page.getByRole("region", { name: "Linked reviews" });
  await expect(panel.getByText(/1 of 2 requests marked merged/)).toBeVisible();
  await expect(panel.getByRole("link", { name: /GitLab !82/ })).toHaveAttribute(
    "href",
    api.review.url,
  );
  await expect(
    panel.getByRole("link", { name: /GitHub #317/ }),
  ).toHaveAttribute("href", web.review.url);
  await expect(panel.getByText("release/2.5", { exact: true })).toBeVisible();
  await expect(
    panel.getByText(
      /Target differs from candidate 2 \(release\/2.5 at bbbbbbbb\)/,
    ),
  ).toBeVisible();
  await panel.getByText("Source CI unavailable").click();
  await expect(panel.getByText("CI ran on a different commit.")).toBeVisible();
  await expect(panel.getByRole("link", { name: "Pipeline" })).toHaveAttribute(
    "href",
    api.review.checks[0].url,
  );
  await panel.getByText("Source CI failed").click();
  await expect(panel.getByRole("link", { name: "Browser" })).toHaveAttribute(
    "href",
    web.review.checks[0].url,
  );
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 980 });
    await expect
      .poll(() => panel.evaluate((el) => el.scrollWidth <= el.clientWidth))
      .toBe(true);
  }
  expect(calls).toBe(1);
  const refresh = panel.getByRole("button", { name: "Refresh linked reviews" });
  await refresh.press("Enter");
  await expect(panel.getByText(/Could not read this request/)).toBeVisible();
  await expect(
    panel.getByRole("link", { name: "Request 317" }),
  ).toHaveAttribute("href", web.review.url);
  await expect(panel.getByText("Source CI failed")).toHaveCount(0);
  await refresh.click();
  await expect(panel.getByText(/The feature changed/)).toBeVisible();
  await expect(panel.getByRole("link")).toHaveCount(0);
  await refresh.click();
  await expect(panel.getByRole("alert")).toContainText(
    "Could not load the linked reviews",
  );
  await expect(panel.getByRole("link")).toHaveCount(0);
});

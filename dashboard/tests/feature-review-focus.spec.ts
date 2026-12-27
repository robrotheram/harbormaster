import { expect, test, type Page } from "@playwright/test";
import type { Feature } from "../src/features/delivery/feature-api";

const now = "2026-12-21T11:00:00Z";
const files = [
  "generated/types.ts",
  "test/reserve.test.ts",
  "migrations/initial.sql",
  "src/reserve.ts",
  "src/" + "nested-".repeat(14) + "name.ts",
].map((path, i) => ({
  work_id: "work_api",
  repository: "API",
  path,
  fingerprint: "file" + i,
  status: "M",
}));
const feature: Feature = {
  id: "reservation",
  title: "Reserve a bike",
  project_id: "bike",
  updated_at: now,
  revision: 4,
  brief: 1,
  stage: "testing",
  risk: "shared",
  owner: "maya",
  reviewer: "sam",
  services: ["API"],
  contracts: [],
  test_services: [],
  work_ids: ["work_api"],
  example: "Only one rider gets the last bike.",
  history: [
    {
      action: "fail",
      note: "Both bookings succeeded in reserve.ts",
      actor: "sam",
      brief: 1,
      candidate: 1,
      at: now,
    },
  ],
  snapshot: {
    number: 2,
    brief: 1,
    attempts: { work_api: "attempt_1" },
    versions: { work_api: "v2" },
    test_plan: "Simultaneously request the last bike.",
    environment: "https://private.example.org",
    repositories: [
      { name: "API", tree: "abcd", target: "main", changed: true },
    ],
    evidence: { files },
  },
  file_delta: {
    previous: 1,
    changed: [files[1], files[3]],
    removed: [{ work_id: "work_api", repository: "API", path: "old-name.ts" }],
  },
};
async function fixture(page: Page, stale = false) {
  const patchReads: string[] = [];
  const writes: { path: string; body: Record<string, string> }[] = [];
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      json: {
        status: "authenticated",
        user: { id: "sam", name: "Sam", email: "sam@example.org" },
      },
    }),
  );
  await page.route("**/dashboard-api/**", (r) => r.fulfill({ json: {} }));
  await page.route("**/ui-api/**", (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const reply = (json: unknown) => route.fulfill({ json });
    if (path.endsWith("/security")) {
      expect(req.postDataJSON()).toEqual({
        attempt: "attempt_1",
        version: "v2",
      });
      return reply({
        version: "v2",
        status: "complete",
        verified: files.map((file) => file.path),
      });
    }
    if (path.endsWith("/repository") && req.method() === "POST") {
      const { review } = req.postDataJSON();
      expect(review).toMatchObject({
        action: "approval-preview",
        version: "v2",
      });
      patchReads.push(review.path);
      return reply({
        review: {
          version: stale ? "other" : "v2",
          files,
          patch:
            "@@ -1 +1 @@\n-old\n+" +
            (review.path === files[3].path ? "bookAtomically()" : "runBoth()") +
            "\n",
        },
      });
    }
    if (req.method() === "POST") {
      writes.push({ path, body: req.postDataJSON() });
      if (path === "/ui-api/work-items")
        return reply({
          id: "work_advice",
          project_id: "bike",
          kind: "research",
          workspace_id: "ws_sam",
        });
      if (path.endsWith("/work_advice/run")) return reply({});
      return route.fulfill({ status: 409, json: { code: "UNEXPECTED_WRITE" } });
    }
    if (path === "/ui-api/projects")
      return reply({
        items: [
          { id: "bike", name: "City Bikes", repositories: [{ name: "API" }] },
        ],
      });
    if (path.endsWith("/members"))
      return reply({
        user_id: "sam",
        items: ["sam", "maya"].map((user_id) => ({
          user_id,
          role: "member",
          status: "active",
          email: user_id + "@example.org",
        })),
      });
    if (path.endsWith("/board"))
      return reply({
        items: [
          {
            id: "work_api",
            project_id: "bike",
            title: "Guard bike count",
            number: 1,
            stage: "review",
            revision: 2,
            work: {
              id: "work_api",
              project_id: "bike",
              workspace_id: "ws_private",
              latest_attempt_id: "attempt_1",
              state: "awaiting_review",
              kind: "software",
              file_space: "worktree",
              chat_access: "outputs",
              controller_id: "maya",
              specification_path: "private-instruction",
              created_at: now,
              updated_at: now,
            },
          },
        ],
      });
    if (path.endsWith("/features")) return reply({ items: [feature] });
    if (path.endsWith("/discussion"))
      return reply({
        items: [
          {
            id: "comment_1",
            attempt: "prior",
            blocking: true,
            path: "src/reserve.ts",
            messages: [
              {
                text: "Check concurrency before merging.",
                author: "sam",
                at: now,
              },
            ],
          },
        ],
      });
    if (path.endsWith("/work_advice/attempts"))
      return reply({
        items: [
          {
            id: "advice_1",
            work_item_id: "work_advice",
            workspace_id: "ws_sam",
            task_id: "task_1",
            state: "completed",
            project_saved: true,
            created_at: now,
          },
        ],
      });
    if (path.endsWith("/advice_1/result"))
      return reply({
        content: "Test with concurrent writers.",
        next_offset: -1,
      });
    return reply({ items: [] });
  });
  await page.goto("/app/projects/bike/team?feature=reservation");
  const focus = page.getByRole("region", { name: "Review focus" });
  const button = (name: string) =>
    focus.getByRole("button", { name, exact: true });
  await expect(focus).toBeVisible();
  return { focus, button, patchReads, writes };
}

test("retest shows changed files and open objections, then reviews only selected evidence", async ({
  page,
}) => {
  const { focus, button, patchReads, writes } = await fixture(page);
  await expect(button("Since candidate 1 · 2")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(button("generated/types.ts")).toHaveCount(0);
  await expect(focus.getByText("In feedback")).toBeVisible();
  await expect(focus.getByText("1 open blocker")).toBeVisible();
  await focus.getByText(/Earlier revision/).click();
  await expect(
    focus.getByText("Check concurrency before merging."),
  ).toBeVisible();
  await focus.getByText(/No longer in the task diffs/).click();
  await expect(focus.getByText("old-name.ts")).toBeVisible();
  expect(patchReads).toEqual([]);
  await button("src/reserve.ts").press("Enter");
  await expect(focus.locator(".feature-focus-patch")).toContainText(
    "bookAtomically",
  );
  expect(patchReads).toEqual(["src/reserve.ts"]);
  await expect(
    focus.getByRole("link", { name: /Full review/ }).last(),
  ).toHaveAttribute("href", /work=work_api.*view=review/);
  await button("Ask an agent").click();
  await focus.getByRole("checkbox", { name: /Include test/ }).uncheck();
  await focus
    .getByLabel("Question for the agent")
    .fill("Can a timeout cause a retry?");
  await focus.getByText("Preview what the agent will receive").click();
  const prompt = await focus.locator(".feature-focus-agent pre").innerText();
  expect(prompt).toContain("bookAtomically()");
  expect(prompt).toContain(feature.example);
  expect(prompt).toContain("Both bookings succeeded");
  expect(prompt).toContain("Can a timeout cause a retry?");
  expect(prompt).not.toMatch(
    /runBoth|private|Check concurrency before merging/,
  );
  expect(writes).toEqual([]);
  await button("Start agent review").click();
  await expect(focus.getByText("Test with concurrent writers.")).toBeVisible();
  expect(writes.map((w) => w.path)).toEqual([
    "/ui-api/work-items",
    "/ui-api/work-items/work_advice/run",
  ]);
  expect(writes[0].body).toMatchObject({
    kind: "research",
    project_id: "bike",
    instruction: prompt,
  });
  expect(writes[0].body).not.toHaveProperty("workspace_id");
  await expect(focus.getByText("1 open blocker")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Record test result" }),
  ).toBeVisible();
});

test("phone users can inspect all paths and stale excerpts cannot start an agent", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 740 });
  const { focus, button, writes } = await fixture(page, true);
  await button("All files · 5").click();
  await button("Show 2 more files").click();
  await expect(button("generated/types.ts")).toBeVisible();
  await button("Ask an agent").click();
  await expect(focus.getByRole("alert")).toContainText("No matching text diff");
  await expect(button("Start agent review")).toBeDisabled();
  expect(writes).toEqual([]);
  expect(
    await focus.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
});

test("agent review withholds removed secrets and unverified files", async ({
  page,
}) => {
  const { focus, button, writes } = await fixture(page);
  await page.route(
    "**/ui-api/projects/bike/checkouts/work_api/security",
    (route) =>
      route.fulfill({
        json: {
          version: "v2",
          status: "complete",
          verified: [files[3].path],
          findings: [
            {
              id: "secret-1",
              type: "Secret",
              severity: "High",
              change: "Fixed",
              rule: "sample-rule",
              repo: "API",
              path: files[3].path,
            },
          ],
        },
      }),
  );
  await button("Ask an agent").click();
  const alert = focus.getByRole("alert");
  await expect(alert).toContainText("suspected secret");
  await expect(alert).toContainText("could not check both sides");
  await expect(focus.locator(".feature-focus-agent pre")).toHaveCount(0);
  await expect(button("Start agent review")).toBeDisabled();
  expect(writes).toEqual([]);
});

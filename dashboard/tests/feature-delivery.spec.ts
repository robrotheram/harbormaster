import { test, expect } from "@playwright/test";
import type { Feature } from "../src/features/delivery/feature-api";

test("an owner and an independent tester reproduce a failure and verify a release", async ({
  page,
}) => {
  const people = ["maya", "sam", "jo"];
  let user = "maya";
  let feature: Feature | undefined;
  let status: Partial<Feature> = {};
  let integrated = false;
  const actions: string[] = [];
  const now = new Date().toISOString();
  await page.route("**/auth/session", (r) =>
    r.fulfill({
      json: {
        status: "authenticated",
        user: { id: user, email: user + "@example.com", name: user },
      },
    }),
  );
  await page.route("**/dashboard-api/**", (r) => r.fulfill({ json: {} }));
  await page.route("**/ui-api/**", async (r) => {
    const path = new URL(r.request().url()).pathname;
    const reply = (json: unknown) => r.fulfill({ json });
    if (path === "/ui-api/projects")
      return reply({
        items: [
          {
            id: "A",
            name: "Shop",
            repositories: ["Orders", "Billing", "Stock", "Mail"].map(
              (name) => ({ name }),
            ),
          },
        ],
      });
    if (path.endsWith("/members"))
      return reply({
        user_id: user,
        can_manage: false,
        items: people.map((user_id) => ({
          user_id,
          status: "active",
          role: "member",
          email: user_id + "@example.com",
        })),
      });
    if (path.endsWith("/capabilities")) return reply({ can_start: true });
    if (path.endsWith("/board"))
      return reply({
        items:
          feature?.work_ids.map((id) => ({
            id,
            number: 1,
            title: "Handle retries",
            priority: "normal",
            stage: integrated ? "done" : "review",
            project_id: "A",
            revision: 1,
            dependencies: [],
            work: {
              id,
              project_id: "A",
              state: integrated ? "completed" : "awaiting_review",
              kind: "software",
              latest_attempt_id: "attempt_1",
              file_space: "worktree",
              controller_id: "jo",
              workspace_id: "ws_1",
              created_at: now,
              updated_at: now,
              approval: integrated
                ? { attempt: "attempt_1", integrated_at: now }
                : undefined,
            },
          })) || [],
      });
    if (path.endsWith("/features")) {
      if (r.request().method() === "GET")
        return reply({ items: feature ? [{ ...feature, ...status }] : [] });
      const { action, revision, brief, note, controller, environment } = r
        .request()
        .postDataJSON();
      actions.push(user + "/" + action);
      if (!feature) {
        expect(brief).toMatchObject({
          risk: "shared",
          owner: "maya",
          reviewer: "sam",
          services: ["Billing"],
          test_services: ["Orders"],
        });
        feature = {
          ...brief,
          id: "feature_1",
          project_id: "A",
          brief: 1,
          revision: 0,
          stage: "draft",
          work_ids: [],
          history: [],
          updated_at: now,
        } as Feature;
      } else expect(revision).toBe(feature.revision);
      if (action === "task") {
        expect(controller).toBe("jo");
        feature.work_ids = ["work_1"];
        feature.stage = "building";
      }
      if (action === "ready") {
        if (feature.snapshot) feature.previous = [feature.snapshot];
        feature.stage = "testing";
        feature.changed_services = ["Billing"];
        const number = (feature.snapshot?.number || 0) + 1;
        feature.snapshot = {
          number,
          brief: 1,
          versions: { work_1: "v" + number },
          attempts: { work_1: "attempt_1" },
          test_plan: note,
          environment,
          repositories: [
            {
              name: "Billing",
              tree: "tree" + number,
              target: "main",
              changed: true,
            },
          ],
        };
      }
      const stages: Record<string, Feature["stage"]> = {
        fail: "changes_requested",
        accept: "accepted",
        integrated: "integrated",
        release: "released",
        verify: "verified",
      };
      feature.stage = stages[action] || feature.stage;
      feature.revision++;
      feature.history.push({
        action,
        actor: user,
        at: now,
        note,
        brief: 1,
        candidate: feature.snapshot?.number,
      });
      return reply(feature);
    }
    if (path.endsWith("/source/1"))
      return r.fulfill({ contentType: "application/zip", body: "fixture" });
    return reply({ items: [] });
  });
  const dialog = page.getByRole("dialog");
  const button = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  const click = (name: string) => button(name).click();
  const act = async (name: string, observation: string, submit = name) => {
    await click(name);
    await dialog.getByRole("textbox").first().fill(observation);
    await click(submit);
  };
  async function switchUser(next: string) {
    user = next;
    await page.reload();
    await expect(
      dialog.getByRole("heading", { name: "Cancel an order" }),
    ).toBeVisible();
  }
  await page.goto("/app/projects/A/team");
  await page.getByRole("button", { name: "New feature" }).click();
  await dialog
    .getByLabel("What should someone be able to do?")
    .fill("Cancel an order");
  await dialog
    .getByLabel("How will you know it works?")
    .fill("Retrying a timeout refunds the order once.");
  await dialog
    .getByRole("group", { name: "Billing" })
    .getByText("Edit")
    .click();
  await dialog.getByRole("group", { name: "Orders" }).getByText("Test").click();
  await dialog.getByLabel("Risk").selectOption("shared");
  await dialog.getByLabel("Tester").selectOption("sam");
  await click("Create feature");
  await click("Add task");
  await dialog.getByLabel("Agent controller").selectOption("jo");
  await click("Create task");
  await click("Ready to test");
  await dialog
    .getByLabel(/How should the tester/)
    .fill("Reset fixtures and replay the timeout.");
  await dialog
    .getByLabel(/Test environment/)
    .fill("https://test.example.org/42");
  await click("Ready to test");
  await expect(button("Prepare new candidate")).toBeVisible();
  await expect(button("Record test result")).toHaveCount(0);
  await switchUser("sam");
  await expect(
    dialog.getByRole("link", { name: "Open test environment" }),
  ).toHaveAttribute("href", "https://test.example.org/42");
  const download = page.waitForEvent("download");
  await click("Download test source");
  expect((await download).suggestedFilename()).toBe("candidate-1.zip");
  await page.setViewportSize({ width: 320, height: 740 });
  await expect
    .poll(() =>
      dialog.evaluate((node) =>
        [node, ...node.querySelectorAll(".feature-scroll")].every(
          (n) => n.scrollWidth <= n.clientWidth + 1,
        ),
      ),
    )
    .toBe(true);
  await act("Record test result", "Two refunds issued", "Request changes");
  await expect(dialog.getByText(/requested changes · Two/)).toBeVisible();
  await switchUser("maya");
  await click("Prepare new candidate");
  await expect(dialog.getByLabel(/How should the tester/)).toHaveValue(
    "Reset fixtures and replay the timeout.",
  );
  await click("Ready to test");
  await expect(
    dialog.getByText(/Changed since the last test · Billing/),
  ).toBeVisible();
  await switchUser("sam");
  await act(
    "Record test result",
    "One refund after the retry",
    "Confirm behavior",
  );
  await expect(dialog.getByText(/Behavior confirmed/)).toBeVisible();
  status = {
    freshness: "stale",
    main_changes: [{ name: "Billing", before: "initial", after: "updated" }],
  };
  await switchUser("maya");
  await expect(dialog.getByText("Main changed in Billing")).toBeVisible();
  await expect(dialog.getByText("initial", { exact: true })).toBeVisible();
  await expect(dialog.getByText("updated", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Behavior confirmed/)).toHaveCount(0);
  await expect(button("Prepare new candidate")).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Integrate" })).toHaveCount(0);
  status = { freshness: "conflict", conflicts: ["Billing/refunds.go"] };
  await switchUser("maya");
  await expect(dialog.getByText("Billing/refunds.go")).toBeVisible();
  await expect(
    dialog.getByRole("link", { name: /Review Handle retries/ }),
  ).toBeVisible();
  await expect(button("Prepare new candidate")).toHaveCount(0);
  // Resume with the original accepted trees and their integration receipts.
  status = {};
  integrated = true;
  await switchUser("maya");
  await act("Confirm integration", "Billing first. Roll back by flag.");
  await act("Record release", "Billing v3");
  await act("Verify release", "One refund per order");
  await expect(dialog.getByText(/Brief 1 · Verified/)).toBeVisible();
  expect(actions).toEqual([
    "maya/create",
    "maya/task",
    "maya/ready",
    "sam/fail",
    "maya/ready",
    "sam/accept",
    "maya/integrated",
    "maya/release",
    "maya/verify",
  ]);
});

test("a task controller can fix a file by hand and keep a conflicting draft", async ({
  page,
}) => {
  let source = "return 2\r\n";
  let edits = 0;
  const base = "/ui-api/projects/A/checkouts/work_1/";
  await page.route("**/ui-api/**", async (r) => {
    const path = new URL(r.request().url()).pathname;
    const reply = (json: unknown) => r.fulfill({ json });
    if (path === "/ui-api/projects")
      return reply({ items: [{ id: "A", name: "Shop" }] });
    if (path === "/ui-api/workspaces")
      return reply({
        items: [{ id: "ws_1", project_id: "A", project_worktrees: true }],
      });
    if (path.endsWith("/members"))
      return reply({
        user_id: "maya",
        can_manage: false,
        items: [
          { user_id: "maya", status: "active", email: "maya@example.org" },
        ],
      });
    if (path === "/ui-api/work-items")
      return reply({
        items: [
          {
            project_id: "A",
            id: "work_1",
            controller_id: "maya",
            file_space: "worktree",
            latest_attempt_id: "attempt_1",
            state: "awaiting_review",
          },
        ],
      });
    if (path === base + "files")
      return reply(
        r.request().method() === "GET"
          ? { paths: ["refund.ts"] }
          : {
              path: "refund.ts",
              content: Buffer.from(source).toString("base64"),
            },
      );
    if (path === base + "repository" && r.request().postDataJSON()?.review) {
      const { review } = r.request().postDataJSON();
      expect(review).toMatchObject({
        action: "edit",
        attempt: "attempt_1",
        path: "refund.ts",
        version: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
      if (++edits === 2)
        return r.fulfill({
          status: 409,
          json: { code: "WORKTREE_REVIEW_CHANGED" },
        });
      expect(review.message).toBe("return 1\r\n");
      source = review.message;
      return reply({ review: { version: "b".repeat(64) } });
    }
    if (path.endsWith("/repository")) return reply({ commits: [] });
    return reply({ items: [] });
  });
  await page.goto("/app/projects/A/files?work=work_1");
  await page
    .getByRole("list", { name: "Folder contents" })
    .getByRole("button", { name: /refund.ts/ })
    .click();
  const edit = page.getByRole("button", { name: "Edit file" });
  const dialog = page.getByRole("dialog");
  const code = dialog.getByRole("textbox");
  const save = dialog.getByRole("button", { name: "Save to worktree" });
  await edit.click();
  await expect(code).toHaveValue("return 2\n");
  await code.fill("return 1\n");
  await save.click();
  await expect(dialog).toBeHidden();
  await edit.click();
  await expect(code).toHaveValue("return 1\n");
  await code.fill("return 3\n");
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Someone changed this file",
  );
  await expect(code).toHaveValue("return 3\n");
  expect(edits).toBe(2);
});

test("the owner can build a brief from an existing task and choose when to adopt a revised design", async ({
  page,
}) => {
  let feature: Feature | undefined;
  let revision = 1;
  const now = new Date().toISOString();
  const card = {
    id: "work_contract",
    project_id: "A",
    title: "Preserve the event contract",
    number: 1,
    revision: 1,
    priority: "normal",
    stage: "planned",
    dependencies: [],
    work: {
      id: "work_contract",
      project_id: "A",
      controller_id: "maya",
      kind: "software",
      state: "planned",
      created_at: now,
      updated_at: now,
    },
  };
  await page.route("**/ui-api/**", async (r) => {
    const path = new URL(r.request().url()).pathname;
    const reply = (json: unknown) => r.fulfill({ json });
    if (path === "/ui-api/projects")
      return reply({ items: [{ id: "A", name: "Shop" }] });
    if (path.endsWith("/members"))
      return reply({
        user_id: "maya",
        can_manage: false,
        items: [
          { user_id: "maya", status: "active", email: "maya@example.org" },
        ],
      });
    if (path.endsWith("/board")) return reply({ items: [card] });
    if (path.endsWith("/work-items")) return reply({ items: [card.work] });
    if (path.endsWith("/design-room"))
      return reply({
        project_id: "A",
        elements: [],
        revision,
        source: "flowchart LR\n Orders --> Mail",
        overview_title: "Shop",
        report_revision: revision,
        report: "# Contract\n\nRead version " + revision,
      });
    if (path.endsWith("/features")) {
      if (r.request().method() === "GET")
        return reply({ items: feature ? [feature] : [] });
      const { action, brief, work } = r.request().postDataJSON();
      if (action === "create") {
        expect(work).toBe(card.id);
        feature = {
          ...brief,
          id: "feature_one",
          project_id: "A",
          revision: 1,
          brief: 1,
          stage: "building",
          work_ids: [work],
          history: [],
          updated_at: now,
        } as Feature;
      } else {
        expect(action).toBe("edit");
        expect(brief.design_revision).toBe(1);
        feature = { ...feature!, ...brief, revision: 2, brief: 2 };
      }
      return reply(feature);
    }
    return reply({ items: [] });
  });
  await page.goto("/app/projects/A/team?work=work_contract");
  await page.getByRole("link", { name: "Start feature from task" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByLabel("What should someone be able to do?"),
  ).toHaveValue(card.title);
  await dialog
    .getByLabel("How will you know it works?")
    .fill("The old client still reads the event.");
  await dialog.getByRole("button", { name: "Create feature" }).click();
  await dialog.getByRole("button", { name: "Edit brief" }).click();
  await dialog.getByText("Published design · revision 1").click();
  await dialog.getByRole("button", { name: "Use this design" }).click();
  await dialog.getByRole("button", { name: "Save brief" }).click();
  await expect(dialog.getByText("Design plan · revision 1")).toBeVisible();
  revision = 2;
  await page.reload();
  await expect(
    dialog.getByText(/Design revision 2 is available/),
  ).toBeVisible();
  await dialog.getByText("Design plan · revision 1").click();
  await expect(dialog.getByText(/Read version 1/)).toBeVisible();
  await dialog.getByRole("link", { name: "Open current plan" }).click();
  await page
    .getByRole("button", { name: "Start feature", exact: true })
    .click();
  await expect(dialog.getByText("Design plan · revision 2")).toBeVisible();
});

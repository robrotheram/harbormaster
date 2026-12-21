import { expect, test } from "@playwright/test";
import type { Feature } from "../src/features/delivery/feature-api";

const now = "2026-12-07T12:00:00Z";
test.beforeEach(async ({ page }) => {
  await page.route("**/auth/session", (r) =>
    r.fulfill({
      json: {
        status: "authenticated",
        user: { id: "maya", name: "Maya", email: "maya@example.org" },
      },
    }),
  );
  await page.route("**/dashboard-api/**", (r) => r.fulfill({ json: {} }));
  await page.route("**/ui-api/**", async (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === "/ui-api/projects")
      return r.fulfill({ json: { items: [{ id: "A", name: "Shop" }] } });
    if (path.endsWith("/members"))
      return r.fulfill({
        json: {
          user_id: "maya",
          can_manage: false,
          items: [
            {
              user_id: "maya",
              email: "maya@example.org",
              status: "active",
              role: "member",
            },
          ],
        },
      });
    return r.fulfill({ json: { items: [] } });
  });
});

test("the controller can discuss a correction, edit the draft and send it once", async ({
  page,
}) => {
  const item = {
    id: "work_one",
    project_id: "A",
    workspace_id: "ws_one",
    controller_id: "maya",
    kind: "software",
    file_space: "worktree",
    automatic_worker: true,
    specification_path: "request.md",
    specification_digest: "a".repeat(64),
    state: "changes_requested",
    latest_attempt_id: "attempt_one",
    created_at: now,
    updated_at: now,
  };
  const attempt = {
    id: item.latest_attempt_id,
    work_item_id: item.id,
    workspace_id: item.workspace_id,
    state: "awaiting_review",
    review_state: "changes_requested",
    review_feedback: "Send one email when two shipments leave together.",
    created_at: now,
    updated_at: now,
    artifacts: [],
  };
  const runs: unknown[] = [];
  await page.route("**/ui-api/**", async (r) => {
    const path = new URL(r.request().url()).pathname;
    const reply = (json: unknown) => r.fulfill({ json });
    if (path.endsWith("/workspaces") && r.request().method() === "GET")
      return reply({
        items: [
          {
            id: "ws_one",
            project_id: "A",
            project_agent: true,
            state: "STOPPED",
            ready: false,
          },
        ],
      });
    if (path.endsWith("/work-items")) return reply({ items: [item] });
    if (path.endsWith("/work-items/work_one")) return reply(item);
    if (path.endsWith("/attempts")) return reply({ items: [attempt] });
    if (path.endsWith("/instruction"))
      return reply({
        work_item_id: item.id,
        project_id: "A",
        instruction: "Notify buyers.",
      });
    if (path.endsWith("/repository"))
      return reply({
        review: { version: "a".repeat(64), uncommitted: true, files: [] },
      });
    if (
      r.request().method() === "POST" &&
      /\/(run|start|continue|workspaces)$/.test(path)
    ) {
      runs.push({ path, body: r.request().postDataJSON() });
      return reply({
        id: "attempt_two",
        work_item_id: item.id,
        workspace_id: item.workspace_id,
        state: "queued",
        created_at: now,
        updated_at: now,
      });
    }
    return r.fallback();
  });
  await page.goto("/app/projects/A/work?work=work_one");
  const changes = page.getByRole("region", { name: "Requested changes" });
  await expect(
    changes.getByRole("link", { name: "Fix it myself" }),
  ).toHaveAttribute("href", /\/files\?work=work_one/);
  await expect(
    page.getByRole("button", { name: "Run original instructions again" }),
  ).toBeVisible();
  const message = page.getByLabel("Message to your agent");
  await message.fill("Keep the existing queue.");
  await changes.getByRole("button", { name: "Discuss" }).click();
  await expect(
    page.getByRole("complementary", { name: "Review discussion" }),
  ).toBeVisible();
  await changes.getByRole("button", { name: "Add feedback to draft" }).click();
  await expect(message).toBeFocused();
  await expect(message).toHaveValue(
    /^Keep the existing queue\.[\s\S]*Send one email/,
  );
  expect(runs).toEqual([]);
  const instruction = (await message.inputValue()) + "\nAdd a regression test.";
  await message.fill(instruction);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect
    .poll(() => runs)
    .toEqual([
      {
        path: "/ui-api/work-items/work_one/continue",
        body: expect.objectContaining({
          instruction,
          expected_attempt_id: attempt.id,
        }),
      },
    ]);
});

test("an author can keep a draft on Escape and merge a teammate's latest title before saving", async ({
  page,
}) => {
  let feature: Feature = {
    id: "shipment",
    project_id: "A",
    stage: "draft",
    revision: 2,
    brief: 1,
    title: "Notify buyers",
    example: "An email arrives.",
    owner: "maya",
    risk: "local",
    services: [],
    test_services: [],
    contracts: [],
    history: [],
    work_ids: [],
    updated_at: now,
  };
  const revisions: number[] = [];
  await page.route("**/ui-api/projects/A/features", async (r) => {
    if (r.request().method() === "GET")
      return r.fulfill({ json: { items: [feature] } });
    const { revision, brief } = r.request().postDataJSON();
    revisions.push(revision);
    if (revisions.length === 1) {
      feature = {
        ...feature,
        revision: 3,
        brief: 2,
        title: "Group email notifications",
      };
      return r.fulfill({ status: 409, json: { code: "FEATURE_CHANGED" } });
    }
    feature = { ...feature, ...brief, revision: 4, brief: 3 };
    return r.fulfill({ json: feature });
  });
  await page.goto("/app/projects/A/team?feature=shipment");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Edit brief" }).click();
  const field = dialog.getByLabel("How will you know it works?");
  const example = "One email covers both shipments.";
  await field.fill(example);
  page.once("dialog", (prompt) => prompt.dismiss());
  await page.keyboard.press("Escape");
  await expect(field).toHaveValue(example);
  const save = dialog.getByRole("button", { name: "Save brief" });
  await save.click();
  const compare = dialog.getByRole("region", { name: "Compare brief changes" });
  await expect(compare).toContainText("Group email notifications");
  await expect(compare).toContainText(example);
  await expect(save).toBeDisabled();
  await compare
    .getByRole("button", { name: "Apply edits to revision 3" })
    .click();
  await expect(
    dialog.getByLabel("What should someone be able to do?"),
  ).toHaveValue("Group email notifications");
  await expect(field).toHaveValue(example);
  expect(revisions).toEqual([2]);
  await save.click();
  await expect(
    dialog.getByRole("button", { name: "Edit brief" }),
  ).toBeVisible();
  expect(revisions).toEqual([2, 3]);
  expect(feature).toMatchObject({
    title: "Group email notifications",
    example,
  });
});

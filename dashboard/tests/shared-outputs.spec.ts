import { mockSession } from "./session";
import { expect, test, type Page } from "@playwright/test";

const now = "2026-12-07T12:00:00Z";

async function sharedTask(
  page: Page,
  access: "outputs" | "audit" | "owner",
  space: "worktree" | "worker",
) {
  const handoff = access === "owner";
  const item = {
    id: "work_example",
    project_id: "A",
    workspace_id: "ws_orders",
    controller_id: handoff ? "maya" : "eli",
    reviewer_id: handoff ? "eli" : "maya",
    chat_access: access,
    kind: "software",
    file_space: space,
    specification_path: "",
    specification_digest: "",
    state: handoff ? "changes_requested" : "awaiting_review",
    latest_attempt_id: "attempt_one",
    created_at: now,
    updated_at: now,
    provider: "codex",
    model: "gpt-example",
  };
  const attempt = {
    id: item.latest_attempt_id,
    work_item_id: item.id,
    workspace_id: item.workspace_id,
    task_id: "earlier_task",
    chat_access: access === "audit" ? "audit" : "outputs",
    state: "awaiting_review",
    created_at: now,
    updated_at: now,
    artifacts: [
      {
        id: "report",
        source_path: "outputs/summary.md",
        content_url: "/v1/artifacts/report/content?project_id=A",
      },
    ],
  };
  const privateRequests: string[] = [];
  const runs: unknown[] = [];
  await mockSession(page, {
    id: "maya",
    name: "Maya",
    email: "maya@example.org",
  });
  await page.route("**/ui-api/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    const reply = (json: unknown) => r.fulfill({ json });
    if (
      /\/(instruction|image|data|history|result|run|start|preview)(\/|$)/.test(
        path,
      ) ||
      (space === "worker" && /\/(files|changes)$/.test(path)) ||
      path.endsWith("/ws_orders/models")
    ) {
      privateRequests.push(path);
      return r.fulfill({ status: 403, json: { code: "FORBIDDEN" } });
    }
    if (path === "/ui-api/projects")
      return reply({ items: [{ id: "A", name: "Shop" }] });
    if (path.endsWith("/members"))
      return reply({
        user_id: "maya",
        can_manage: access === "audit",
        items: [
          {
            user_id: "maya",
            email: "maya@example.org",
            status: "active",
            role: access === "audit" ? "admin" : "member",
          },
        ],
      });
    if (path.endsWith("/workspaces"))
      return reply({
        items: [
          {
            id: "ws_orders",
            name: "Orders",
            project_id: "A",
            state: "RUNNING",
          },
          {
            id: "ws_reports",
            name: "Reports",
            project_id: "A",
            state: "RUNNING",
          },
        ],
      });
    if (path.endsWith("/work-items")) return reply({ items: [item] });
    if (path.endsWith("/work-items/work_example")) return reply(item);
    if (path.endsWith("/attempts")) return reply({ items: [attempt] });
    if (path.endsWith("/artifacts/report/content"))
      return r.fulfill({
        contentType: "text/plain",
        body: "# Shipped orders\n\n![Private image](outputs/example.png)\n\n[Raw](outputs/data.csv)",
      });
    if (path.endsWith("/files")) return reply({ paths: [] });
    if (path.endsWith("/changes"))
      return reply({
        files: [{ path: "orders.ts", status: "A", source: "YWJj" }],
      });
    if (path.endsWith("/repository"))
      return reply({
        review: {
          version: "b".repeat(64),
          uncommitted: true,
          files: [{ path: "orders.ts", status: "A" }],
        },
      });
    if (path.endsWith("/continue")) {
      runs.push(r.request().postDataJSON());
      return reply({
        id: "attempt_two",
        work_item_id: item.id,
        workspace_id: "ws_reports",
        chat_access: "owner",
        state: "queued",
        created_at: "2026-12-07T12:10:00Z",
        updated_at: "2026-12-07T12:10:00Z",
      });
    }
    return reply({ items: [] });
  });
  await page.goto("/app/projects/A/work?work=work_example");
  return { privateRequests, runs };
}

for (const access of ["outputs", "audit"] as const) {
  test(`${access} opens retained outputs without requesting a private chat or worker files`, async ({
    page,
  }) => {
    const { privateRequests } = await sharedTask(page, access, "worker");
    const task = page.getByRole("region", { name: "Shared task outputs" });
    await expect(task.getByText(/conversation is private/)).toBeVisible();
    const header = task.locator(".conversation-thread-heading");
    await expect(
      header.getByRole("button", { name: "Task details", exact: true }),
    ).toHaveText("Details");
    await expect(header).not.toContainText(/Orders|Codex gpt-example/);
    await header
      .getByRole("button", { name: "Task details", exact: true })
      .click();
    const details = page.locator(".thread-details-sheet");
    await expect(details).toBeVisible();
    await expect(
      details.getByRole("region", { name: "Private chat" }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await header.getByRole("button", { name: "Task settings" }).click();
    const settings = page.getByRole("dialog", { name: "Task settings" });
    await settings.getByText("Task and run details").click();
    await expect(
      settings.getByText("Orders · Codex gpt-example"),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      task.getByRole("button", { name: "outputs/summary.md" }),
    ).toBeVisible();
    await task.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(
      task.getByRole("heading", { name: "Shipped orders" }),
    ).toBeVisible();
    await expect(page.getByLabel("Message to your agent")).toHaveCount(0);
    await expect(
      task.getByRole("button", {
        name: /Conversation|Review tools|Retry task|Edit shared task title/,
      }),
    ).toHaveCount(0);
    await task.getByRole("button", { name: "Review", exact: true }).click();
    await expect(
      page.getByRole("region", { name: "Thread review" }),
    ).toBeVisible();
    expect(privateRequests).toEqual([]);
  });
}

test("teammates can review changed files and open team discussion", async ({
  page,
}) => {
  const { privateRequests } = await sharedTask(page, "outputs", "worktree");
  await expect(
    page.getByRole("button", { name: "orders.ts, Added" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Review", exact: true }).click();
  const overview = page.getByRole("region", { name: "AI review" });
  await expect(overview).toContainText("Added orders.ts");
  await expect(overview).not.toContainText("Agent reply");
  await page
    .getByRole("button", { name: /^Discussion/ })
    .first()
    .click();
  await expect(
    page.getByRole("complementary", { name: "Review discussion" }),
  ).toBeVisible();
  await expect(page.getByLabel("Message to your agent")).toHaveCount(0);
  expect(privateRequests).toEqual([]);
});

test("a new controller can send fresh instructions to another worker without reading or retrying earlier messages", async ({
  page,
}) => {
  const { privateRequests, runs } = await sharedTask(page, "owner", "worktree");
  const earlier = page.getByRole("link", { name: /View outputs from/ });
  await expect(earlier).toBeVisible();
  await expect(
    page.getByText("Next message goes to Project Agent"),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: /Run original instructions again|Retry task/,
    }),
  ).toHaveCount(0);
  await earlier.click();
  await expect(
    page.getByRole("button", { name: "orders.ts, Added" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Task settings" }).click();
  await page.getByLabel("Worker for next message").selectOption("ws_reports");
  await page.keyboard.press("Escape");
  await expect(page.getByText("Next message goes to Reports")).toBeVisible();
  const instruction = "Keep the order summary and check duplicate events.";
  await page.getByLabel("Message to your agent").fill(instruction);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect
    .poll(() => runs)
    .toEqual([
      expect.objectContaining({
        expected_attempt_id: "attempt_one",
        workspace_id: "ws_reports",
        instruction,
      }),
    ]);
  await expect(page.getByLabel("Message to your agent")).toHaveValue("");
  expect(privateRequests).toEqual([]);
});

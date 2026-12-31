import { mockSpeech } from "./voice-fixture";
import { test, expect, type Locator, type Page } from "@playwright/test";
import type { Workspace } from "../src/shared/types";
import { checkAccessibility, checkRegion } from "./accessibility";
import { readFile } from "node:fs/promises";

async function expectAlignedControls(...controls: Locator[]) {
  const boxes = await Promise.all(
    controls.map((control) => control.boundingBox()),
  );
  for (const box of boxes) {
    expect(box).not.toBeNull();
    expect(box!.y).toBeCloseTo(boxes[0]!.y, 0);
    expect(box!.height).toBe(boxes[0]!.height);
  }
}

async function openTaskDetails(page: Page) {
  const trigger = page.getByRole("button", { name: /^Task details/ });
  await trigger.focus();
  await trigger.press("Enter");
  await expect(page.locator(".thread-details-sheet")).toBeVisible();
}

async function changeReviewSetting(page: Page, name: string) {
  const settings = page.getByRole("button", {
    name: "Task settings",
    exact: true,
  });
  await settings.click();
  await page
    .getByRole("dialog", { name: "Task settings" })
    .getByRole("button", { name, exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(settings).toBeFocused();
}

async function previewTool(page: Page, name: string) {
  await page
    .getByRole("button", { name: "Preview options", exact: true })
    .click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}
async function selectThreadView(
  page: Page,
  name: "Conversation" | "Workspace" | "Review",
) {
  if (page.viewportSize()!.width < 640) {
    await page.getByRole("button", { name: /^Thread view:/ }).click();
    await page.getByRole("menuitemradio", { name, exact: true }).click();
  } else {
    await page.getByRole("button", { name, exact: true }).click();
  }
}

async function conversationTool(page: Page, name: string) {
  await selectThreadView(page, "Workspace");
  await page
    .getByRole("group", { name: "Workspace tools" })
    .getByRole("button", { name, exact: true })
    .click();
}

async function conversationFixture(
  page: Page,
  initial: "new" | "draft" | "awaiting_review" = "new",
) {
  const now = "2026-11-12T12:00:00Z";
  const item = {
    id: "work_one",
    project_id: "A",
    workspace_id: "ws_one",
    specification_path: "spec.md",
    specification_digest: "a".repeat(64),
    kind: "research",
    state: "draft",
    archived: false,
    created_at: now,
    updated_at: now,
    latest_attempt_id: "",
  };
  const attempts: Record<string, any>[] = [];
  const posts: { path: string; body: Record<string, any> }[] = [];
  const state = {
    exists: initial !== "new",
    failContinue: false,
    applicationsError: 0,
    foreignHistory: false,
    alternateWorker: false,
    request: "Investigate the experiment.",
    reply: "All four tests passed. The report is ready.",
    previousAnswer: "",
    requestOnOlderPage: false,
    connects: 0,
    report:
      "# Results\nAll four tests passed.\n<script>window.untrusted=true</script>",
  };
  const workerDefaults = {
    project_id: "A",
    runtime_type: "docker",
    isolation_status: "ready",
    network_status: "ready",
    active_runs: 0,
    background_jobs: 0,
    cpu_limit: 1,
    memory_limit_bytes: 1073741824,
    created_at: now,
    updated_at: now,
  };
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const addRun = (parent = "", message?: string) => {
    const n = attempts.length + 1;
    const attempt = {
      id: `attempt_${n}`,
      work_item_id: item.id,
      workspace_id: item.workspace_id,
      task_id: `task_${n}`,
      state: "running",
      created_at: `2026-11-12T12:0${n}:00Z`,
      updated_at: now,
      parent_attempt_id: parent,
      message,
      artifacts: [],
    };
    attempts.push(attempt);
    item.state = "running";
    item.latest_attempt_id = attempt.id;
    return attempt;
  };
  const finish = () => {
    const a = attempts.at(-1)!;
    a.state = "awaiting_review";
    item.state = "awaiting_review";
    a.artifacts = [
      {
        id: `artifact_${attempts.length}`,
        source_path: "outputs/report.md",
        size_bytes: 80,
        content_url: `/v1/work-items/work_one/artifacts/artifact_${attempts.length}/content?project_id=A`,
      },
    ];
  };
  if (initial === "awaiting_review") {
    addRun();
    finish();
  }
  const apps: Record<string, any>[] = [];
  const ports: { port: number; listener: string }[] = [];
  await page.route("**/ui-api/**", async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname;
    if (path.endsWith("/checkouts/work_one/security"))
      return route.fulfill({
        json: { version: req.postDataJSON().version, status: "complete" },
      });
    if (path.endsWith("/models"))
      return route.fulfill({
        json: {
          workspace_id: "ws_one",
          default_provider: "codex",
          default_model: "worker-model",
          items: [
            { provider: "codex", model: "worker-model" },
            { provider: "claude", model: "chosen-model" },
          ],
        },
      });
    if (path.endsWith("/ports"))
      return route.fulfill({ json: { items: ports } });
    if (path.endsWith("/applications")) {
      if (req.method() === "POST") {
        const body = req.postDataJSON();
        posts.push({ path, body });
        const app = {
          id: "service_live",
          state: "active",
          ready: true,
          logs: "Listening on port 4173",
          application: body.application,
        };
        apps.push(app);
        return route.fulfill({ status: 201, json: app });
      }
      if (state.applicationsError)
        return route.fulfill({
          status: state.applicationsError,
          json: {
            code:
              state.applicationsError === 403
                ? "FORBIDDEN"
                : "WORKSPACE_UNAVAILABLE",
          },
        });
      return route.fulfill({ json: { items: apps } });
    }
    if (path.endsWith("/services/service_live/revoke")) {
      const app = apps.find(({ id }) => id === "service_live")!;
      app.state = "revoked";
      return route.fulfill({ json: app });
    }
    if (path.endsWith("/services/service_live/connect")) {
      state.connects++;
      return route.fulfill({
        json: {
          preview_url: `http://preview-0123456789abcdef0123456789abcdef.localhost:4173/connect#ticket=test${state.connects}`,
        },
      });
    }
    if (req.method() === "POST") {
      const body = req.postDataJSON();
      posts.push({ path, body });
      if (path === "/ui-api/work-items") {
        state.exists = true;
        if (body.empty_thread) {
          item.specification_path = "";
          item.specification_digest = "";
        }
        return route.fulfill({ status: 201, json: item });
      }
      if (path.endsWith("/archive")) {
        item.archived = body.archived;
        return route.fulfill({ json: item });
      }
      if (path.endsWith("/run"))
        return route.fulfill({ status: 202, json: addRun() });
      if (path.endsWith("/review")) {
        item.state = "completed";
        attempts.at(-1)!.review_state = "accepted";
        return route.fulfill({ json: item });
      }
      if (path.endsWith("/continue")) {
        if (state.failContinue) {
          state.failContinue = false;
          return route.fulfill({
            status: 503,
            json: { code: "WORKSPACE_UNAVAILABLE" },
          });
        }
        if (body.workspace_id) item.workspace_id = body.workspace_id;
        if (!body.expected_attempt_id) {
          item.specification_path = "work-requests/first.md";
          item.specification_digest = "b".repeat(64);
          state.request = body.instruction;
        }
        const a = addRun(body.expected_attempt_id, body.instruction);
        return route.fulfill({ status: 202, json: a });
      }
      if (path.endsWith("/cancel")) {
        item.state = "cancelled";
        attempts.at(-1)!.state = "cancelled";
        return route.fulfill({ json: item });
      }
    }
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: {
          items: [
            { id: "A", name: "Research", created_at: now },
            { id: "B", name: "Other project", created_at: now },
          ],
        },
      });
    if (path === "/ui-api/workspaces")
      return route.fulfill({
        json: {
          items:
            url.searchParams.get("project_id") === "B"
              ? []
              : ([
                  {
                    ...workerDefaults,
                    id: "ws_one",
                    name: "Research worker",
                    agent_kind: "codex",
                    state: state.alternateWorker ? "STOPPED" : "READY",
                    ready: !state.alternateWorker,
                  },
                  ...(state.alternateWorker
                    ? [
                        {
                          ...workerDefaults,
                          id: "ws_two",
                          name: "Backup worker",
                          state: "STOPPED",
                          ready: false,
                        },
                      ]
                    : []),
                ] satisfies Workspace[]),
        },
      });
    if (path === "/ui-api/work-items")
      return route.fulfill({
        json: {
          items:
            state.exists && url.searchParams.get("project_id") !== "B"
              ? [item]
              : [],
        },
      });
    if (path === "/ui-api/work-items/work_one")
      return route.fulfill({ json: item });
    if (path.endsWith("/attempts"))
      return route.fulfill({ json: { items: attempts } });
    if (path.endsWith("/instruction"))
      return route.fulfill({
        json: {
          project_id: "A",
          work_item_id: item.id,
          instruction: state.request,
        },
      });
    if (path.includes("/artifacts/"))
      return route.fulfill({
        body: state.report,
        contentType: "application/octet-stream",
      });
    if (path.endsWith("/history")) {
      const a = attempts.find((a) => a.id === path.split("/").at(-2));
      const task = a?.task_id;
      const episode = state.foreignHistory ? "task_foreign" : task;
      const record = (seq: number, kind: string, content: string) => ({
        id: `hist_${task}_${seq}`,
        seq,
        episode_id: episode,
        at: now,
        captured_at: now,
        source: "codex",
        kind,
        content,
        capture_scope: "live",
      });
      const records = a
        ? [
            record(
              1,
              "user.message",
              a.message && a.parent_attempt_id
                ? `Continue the same work in this workspace. Read the old request.\n\nCurrent request:\n${a.message}`
                : state.request,
            ),
            {
              ...record(2, "tool.call", "python3 -m unittest -v"),
              tool: "terminal",
            },
          ]
        : [];
      if (state.requestOnOlderPage) records.shift();
      if (a?.state === "awaiting_review" && state.previousAnswer)
        records.splice(
          1,
          1,
          record(2, "assistant.message", state.previousAnswer),
        );
      if (a?.state === "awaiting_review")
        records.push(record(3, "assistant.message", state.reply));
      return route.fulfill({
        json: {
          project_id: "A",
          workspace_id: a?.workspace_id || "ws_one",
          cache:
            state.alternateWorker && a?.workspace_id === "ws_one"
              ? { synced_at: now, cached_through: 3, source_high_watermark: 3 }
              : null,
          page: {
            records,
            next_before: state.requestOnOlderPage ? 2 : 0,
            high_watermark: 3,
            schema_version: 1,
            bytes_used: 100,
            capture_limited: false,
          },
        },
      });
    }
    if (path.endsWith("/result"))
      return route.fulfill({ json: { content: "", next_offset: -1 } });
    if (path.endsWith("/changes"))
      return route.fulfill({ body: "null", contentType: "application/json" });
    if (path.endsWith("/files")) return route.fulfill({ json: { paths: [] } });
    return route.fulfill({ json: { items: [] } });
  });
  return { item, attempts, posts, state, addRun, finish, errors, apps, ports };
}

test("typing and voice keep the same composer and action positions", async ({
  page,
}) => {
  await mockSpeech(page);
  await conversationFixture(page, "awaiting_review");
  await page.goto("/app/projects/A/work?work=work_one");
  await page.evaluate(() => localStorage.setItem("words", ""));
  const bar = page.locator(".conversation-compose-input");
  const button = (name: string) =>
    bar.getByRole("button", { name, exact: true });
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 820 });
    await expect(button("Talk and send")).toBeEnabled();
    const frame = await bar.boundingBox();
    const mic = await button("Talk and send").boundingBox();
    const send = await button("Send").boundingBox();
    await button("Talk and send").click();
    await expect(button("Send now")).toBeEnabled();
    expect(await bar.boundingBox()).toEqual(frame);
    expect(await button("Cancel").boundingBox()).toEqual(mic);
    expect(await button("Send now").boundingBox()).toEqual(send);
    await expect(bar.locator(".voice-wave")).toBeInViewport();
    await button("Close voice controls").click();
    await expect(button("Talk and send")).toBeVisible();
    expect(await bar.boundingBox()).toEqual(frame);
  }
  const field = bar.getByRole("textbox");
  await field.fill("Keep the full draft readable when the screen is narrow.");
  const draft = (await field.boundingBox())!;
  const send = (await button("Send").boundingBox())!;
  expect(draft.y + draft.height).toBeLessThanOrEqual(send.y);
  expect(await bar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

test("work voice sends finished instructions and reads the completed run once", async ({
  page,
}) => {
  await mockSpeech(page);
  const f = await conversationFixture(page, "awaiting_review");
  await page.goto("/app/projects/A/work?work=work_one");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await expect(button("Read reply aloud")).toBeVisible();
  await page.evaluate(() =>
    localStorage.setItem("words", "When will the report be ready?"),
  );
  await button("Talk and send").click();
  const field = page.getByLabel("Message to your agent");
  await expect(field).toHaveValue("When will the report be ready?");
  await expect(button("Send")).toHaveCount(0);
  expect(f.posts.filter((p) => p.path.endsWith("/continue"))).toHaveLength(0);
  f.state.reply = "The report will be ready tomorrow.";
  await page.evaluate(() => window.dispatchEvent(new Event("finish-speech")));
  await expect(button("Stop task")).toBeVisible();
  await expect(
    page.getByText("Stop the run to send new instructions."),
  ).toHaveCount(0);
  await expect(page.locator(".voice-wave")).toHaveCount(0);
  await expect(field).toHaveValue("");
  await expect(field).toBeHidden();
  const header = page.locator(".conversation-thread-heading");
  const composer = page.locator(".conversation-composer");
  await expect(header.getByRole("button", { name: "Stop task" })).toHaveText(
    "Stop task",
  );
  await expect(composer.getByRole("button", { name: "Stop task" })).toHaveCount(
    0,
  );
  const thinking = page.locator(".voice-thinking");
  const animation = () =>
    thinking.evaluate((el) => getComputedStyle(el, "::before").animationName);
  await expect(thinking).toBeVisible();
  const status = composer.getByRole("status");
  await expect(status).toHaveText("Thinking…");
  await expect(status).toHaveClass("sr-only");
  expect(await animation()).toBe("voice-thinking");
  await expect(button("Mute reply")).toHaveText("");
  await button("Mute reply").hover();
  await expect(
    page.getByRole("tooltip", { name: "Mute reply", exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 320, height: 720 });
  await expect(thinking).toBeInViewport();
  await expect(button("Stop task")).toBeInViewport();
  await button("Mute reply").click();
  await expect(button("Unmute reply")).toHaveText("");
  await expect(button("Unmute reply")).toBeInViewport();
  await button("Voice settings").focus();
  await page.keyboard.press("Tab");
  await expect(button("Unmute reply")).toBeFocused();
  await expect(
    page.getByRole("tooltip", { name: "Unmute reply", exact: true }),
  ).toBeVisible();
  const line = await thinking.boundingBox();
  const speaker = await button("Unmute reply").boundingBox();
  expect(line!.x + line!.width).toBeLessThan(speaker!.x);
  expect(line!.y).toBeGreaterThan(speaker!.y);
  expect(line!.y).toBeLessThan(speaker!.y + speaker!.height);
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await animation()).toBe("none");
  await button("Unmute reply").click();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  expect(f.posts.filter((p) => p.path.endsWith("/cancel"))).toHaveLength(0);
  await page.setViewportSize({ width: 1280, height: 720 });
  expect(f.posts.find((p) => p.path.endsWith("/continue"))?.body).toMatchObject(
    {
      instruction: "When will the report be ready?",
      expected_attempt_id: "attempt_1",
    },
  );
  const spoken = () => page.evaluate(() => localStorage.getItem("spoken"));
  expect(await spoken()).toBeNull();
  f.finish();
  await expect(button("Stop reply audio")).toBeVisible({ timeout: 12000 });
  await expect(
    composer.getByRole("button", { name: /Stop.*audio/ }),
  ).toHaveCount(0);
  await expect(thinking).toHaveCount(0);
  await expect(status).toHaveText("Speaking");
  await expect(status).toHaveClass("sr-only");
  await expect(button("Talk and send")).toHaveText("");
  expect(await spoken()).toBe(f.state.reply);
  await button("Talk and send").click();
  await expect(button("Stop reply audio")).toBeHidden();
  await selectThreadView(page, "Workspace");
  await expect(button("Cancel")).toBeHidden();
  await expect(field).toHaveValue("");
  expect(await page.evaluate(() => localStorage.getItem("aborted"))).toBe(
    "yes",
  );
  await selectThreadView(page, "Conversation");
  await button("Read reply aloud").last().click();
  await expect(button("Stop reply audio")).toBeVisible();
  await expect(page.locator(".voice-replay")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(button("Stop reply audio")).toHaveCount(0);
  expect(await spoken()).toBe(f.state.reply.repeat(2));
  expect(f.errors).toEqual([]);
});

test("voice mute and playback controls leave the task running, Stop task cancels it", async ({
  page,
}) => {
  await mockSpeech(page);
  const f = await conversationFixture(page, "awaiting_review");
  await page.goto("/app/projects/A/work?work=work_one");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const ask = async () => {
    await button("Talk and send").click();
    await page.evaluate(() => window.dispatchEvent(new Event("finish-speech")));
    await expect(button("Stop task")).toBeEnabled();
  };
  const cancellations = () => f.posts.filter((p) => p.path.endsWith("/cancel"));
  await ask();
  await button("Mute reply").click();
  await expect(button("Unmute reply")).toBeVisible();
  f.finish();
  await expect(page.getByText("Ready to talk")).toHaveClass("sr-only", {
    timeout: 12000,
  });
  await expect(button("Talk and send")).toHaveText("");
  await page.setViewportSize({ width: 320, height: 720 });
  const mic = await button("Talk and send").boundingBox();
  const wave = await page.locator(".voice-wave").boundingBox();
  expect(wave!.x + wave!.width).toBeLessThan(mic!.x);
  expect(wave!.y).toBeGreaterThanOrEqual(mic!.y);
  expect(wave!.y + wave!.height).toBeLessThanOrEqual(mic!.y + mic!.height);
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(button("Read reply aloud")).toHaveCount(2);
  expect(await page.evaluate(() => localStorage.getItem("spoken"))).toBeNull();
  await button("Hide earlier conversation").click();
  await expect(button("Read reply aloud")).toHaveCount(1);
  await ask();
  await expect(button("Mute reply")).toBeVisible();
  await button("Show earlier conversation").click();
  await expect(button("Read reply aloud")).toHaveCount(2);
  await button("Read reply aloud").first().click();
  await expect(button("Stop reply audio")).toBeVisible();
  await expect(page.locator(".voice-replay")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(button("Stop reply audio")).toHaveCount(0);
  await expect(button("Mute reply")).toBeVisible();
  expect(cancellations()).toHaveLength(0);
  await button("Stop task").click();
  await expect(button("Stop task")).toHaveCount(0);
  expect(cancellations()).toHaveLength(1);
  expect(f.errors).toEqual([]);
});

test("archives a thread and restores it after reloading", async ({ page }) => {
  await page.setViewportSize({ width: 2000, height: 1000 });
  const f = await conversationFixture(page, "draft");
  await page.goto("/app/projects/A/work?work=work_one");
  await expect(
    page.getByRole("button", { name: "Archive thread", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "Task settings" }).click();
  await page
    .getByRole("button", { name: "Archive thread", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Create thread" }),
  ).toBeVisible();
  await page.reload();
  const filters = page.getByRole("button", {
    name: /Filter threads by status/,
  });
  await expect(filters).toHaveText("All threads (0)");
  await filters.click();
  await page.getByRole("menuitemradio", { name: "Archived (1)" }).click();
  await page
    .getByRole("button", { name: /Investigate the experiment/ })
    .click();
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "Task settings" }).click();
  await page.getByRole("button", { name: "Restore thread" }).click();
  await expect(filters).toHaveText("All threads (1)");
  await page.getByRole("button", { name: "Task settings" }).click();
  await expect(
    page.getByRole("button", { name: "Archive thread", exact: true }),
  ).toBeVisible();
  expect(
    f.posts
      .filter((post) => post.path.endsWith("/archive"))
      .map((post) => post.body),
  ).toEqual([
    { project_id: "A", archived: true },
    { project_id: "A", archived: false },
  ]);
});

async function chooseWorker(page: Page) {
  await page.getByText("Advanced options", { exact: true }).click();
  await page.getByLabel("Worker", { exact: true }).selectOption("ws_one");
}

test("starts work, shows live tools, inspects files, accepts, and sends changes in one conversation", async ({
  page,
}) => {
  const f = await conversationFixture(page);
  await page.goto("/app/projects/A/work");
  await chooseWorker(page);
  await page
    .getByLabel("Model", { exact: true })
    .selectOption(JSON.stringify(["claude", "chosen-model"]));
  await page.getByText("Keep specific output files", { exact: true }).click();
  await page.getByLabel("Retained output paths").fill("outputs/report.md");
  await page.getByLabel("Work profile").selectOption("software");
  await page
    .getByRole("button", { name: "Create thread", exact: true })
    .click();
  await expect(page).toHaveURL(/work=work_one/);
  expect(
    f.posts.find((p) => p.path === "/ui-api/work-items")?.body,
  ).toMatchObject({ provider: "claude", model: "chosen-model" });
  await page
    .getByLabel("Message to your agent")
    .fill("Investigate the experiment.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(
    page
      .locator(".conversation-message")
      .getByText("Investigate the experiment.", { exact: true }),
  ).toBeVisible();
  await page.getByText("1 tool action", { exact: true }).click();
  await page.getByText("Terminal call", { exact: true }).click();
  await expect(
    page.getByText("python3 -m unittest -v", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Stop task", exact: true }),
  ).toBeVisible();
  f.finish();
  await expect(
    page.getByText("All four tests passed. The report is ready.", {
      exact: true,
    }),
  ).toBeVisible({ timeout: 10000 });
  await conversationTool(page, "Files");
  const files = page.getByRole("region", { name: "Task files" });
  await files
    .getByRole("button", { name: "outputs/report.md", exact: true })
    .click();
  await expect(
    files.getByText("All four tests passed.", { exact: false }),
  ).toBeVisible();
  expect(await page.evaluate(() => "untrusted" in window)).toBe(false);
  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(page.getByText("Review output", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Workspace", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Approve this revision" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Task settings" }).click();
  const settings = page.getByRole("dialog", { name: "Task settings" });
  const approve = settings.getByRole("button", {
    name: "Approve this revision",
  });
  await approve.click();
  await expect(approve).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await page
    .getByRole("button", { name: "Switch thread", exact: true })
    .click();
  await page.getByRole("button", { name: "Filter threads by status" }).click();
  await expect(
    page.getByRole("menuitemradio", { name: "Done (1)", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(
    page
      .locator(".conversation-thread-heading")
      .getByText("Accepted", { exact: true }),
  ).toHaveCount(0);
  await page
    .getByLabel("Message to your agent")
    .fill("Add a comparison experiment.");
  f.state.failContinue = true;
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  await expect(page.getByLabel("Message to your agent")).toHaveValue(
    "Add a comparison experiment.",
  );
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page).not.toHaveURL(/attempt=/);
  await expect(
    page.getByText("Add a comparison experiment.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Continue the same work in this workspace.", {
      exact: false,
    }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Stop task", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Retry task", exact: true }),
  ).toBeVisible();
  const retry = page
    .locator(".conversation-message")
    .getByRole("button", { name: "Retry task", exact: true });
  await expect(retry).toHaveCount(1);
  await expect(
    page
      .locator(".conversation-composer")
      .getByRole("button", { name: "Retry task" }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Enter to send · Shift+Enter for a new line", {
      exact: true,
    }),
  ).toHaveCount(0);
  await retry.click();
  await expect(
    page.getByRole("button", { name: "Stop task", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry task", exact: true }),
  ).toHaveCount(0);
  const revisions = f.posts.filter(
    (p) => p.path.endsWith("/continue") && p.body.expected_attempt_id,
  );
  expect(revisions).toHaveLength(2);
  expect(f.posts.filter((p) => p.path.endsWith("/review"))).toHaveLength(1);
  expect(revisions[0].body.idempotency_key).toBe(
    revisions[1].body.idempotency_key,
  );
  expect(revisions[1].body).toMatchObject({
    project_id: "A",
    instruction: "Add a comparison experiment.",
    expected_attempt_id: "attempt_1",
  });
  expect(f.errors).toEqual([]);
});

test("conversation is scoped to the selected task and project and fits narrow screens", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  await page.goto("/app/projects/A/work?work=work_one");
  await page.getByRole("button", { name: "Start task", exact: true }).click();
  f.finish();
  await expect(
    page.getByText("All four tests passed. The report is ready.", {
      exact: true,
    }),
  ).toBeVisible({ timeout: 10000 });
  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(
      width < 640
        ? page.getByRole("button", { name: /^Thread view:/ })
        : page.getByRole("button", { name: "Workspace", exact: true }),
    ).toBeVisible();
    if (width >= 1024) {
      await expect
        .poll(async () => {
          const rail = await page.locator(".factory-sidebar").boundingBox();
          const header = await page.locator(".factory-header").boundingBox();
          return Math.abs(header!.x - rail!.x - rail!.width);
        })
        .toBeLessThanOrEqual(1);
    }
    await page.evaluate(() => scrollTo(0, 0));
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByLabel("Message to your agent").fill("Private project draft");
  await page
    .getByRole("button", { name: "Switch project: Research", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Other project", exact: true })
    .click();
  await expect(
    page.getByText("All four tests passed. The report is ready.", {
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Message to your agent")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "New agent thread", exact: true }),
  ).toBeVisible();
  f.state.foreignHistory = true;
  await page.goto("/app/projects/A/work?work=work_one");
  await expect(page.getByRole("alert").first()).toBeVisible();
  await expect(
    page
      .locator(".conversation-message")
      .getByText("Investigate the experiment.", { exact: true }),
  ).toHaveCount(0);
  expect(f.errors).toEqual([]);
});

test("starts and stops a workspace application from the conversation", async ({
  page,
  context,
}) => {
  const f = await conversationFixture(page, "draft");
  f.item.kind = "software";
  f.apps.push({
    id: "service_desktop",
    state: "active",
    ready: true,
    application: { kind: "desktop", port: 6080 },
  });
  f.ports.push({ port: 6080, listener: "listener_desktop" });
  await context.route(
    "http://preview-0123456789abcdef0123456789abcdef.localhost:4173/**",
    (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<h1>Preview application</h1>",
      }),
  );
  await page.goto("/app/projects/A/work?work=work_one");
  const preview = page.getByRole("complementary", {
    name: "Preview workspace",
  });
  if (
    !(await page
      .getByRole("button", { name: "Preview options", exact: true })
      .isVisible())
  )
    await conversationTool(page, "Preview");
  await expect(
    page.getByRole("tab", { name: "Desktop", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Ask agent to run app" }),
  ).toBeVisible();
  await previewTool(page, "Preview settings and logs");
  await page.getByLabel("Application directory").fill("my-app");
  await page.getByRole("button", { name: "Start preview" }).click();
  await expect(
    page
      .frameLocator('iframe[title="Application preview"]')
      .getByRole("heading"),
  ).toHaveText("Preview application");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const popupPromise = page.waitForEvent("popup");
  await previewTool(page, "Open preview in new tab");
  const popup = await popupPromise;
  await expect(
    popup.getByRole("heading", { name: "Preview application" }),
  ).toBeVisible();
  await previewTool(page, "Application logs");
  await expect(
    page.getByText("Listening on port 4173", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Close", exact: true })
    .click();
  if (
    !(await page
      .getByRole("button", { name: "Preview options", exact: true })
      .isVisible())
  )
    await conversationTool(page, "Preview");
  await previewTool(page, "Preview settings and logs");
  await page.getByRole("button", { name: "Stop app" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await conversationTool(page, "Preview");
  await expect(
    preview.getByRole("button", { name: "Restart preview" }),
  ).toBeVisible();
  expect(
    f.posts.find((p) => p.path.endsWith("/applications"))?.body.application,
  ).toEqual({
    directory: "my-app",
    command: 'python3 -m http.server "$PORT" --bind 127.0.0.1',
    port: 4173,
  });
  await popup.close();
  expect(f.errors).toEqual([]);
});

test("web development shows interactive output alongside its web preview", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  f.item.kind = "software";
  f.state.reply =
    "```workbench-chart\nexperiment,score\nbaseline,72\nrevision,86\n```";
  await page.goto("/app/projects/A/work?work=work_one");
  await page.getByRole("button", { name: "Start task", exact: true }).click();
  f.finish();
  await page.reload();
  await page.getByRole("button", { name: "Workspace", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Output" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    page.getByRole("img", { name: "score by experiment" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Explore", exact: true }).click();
  await page.getByLabel("Chart type").selectOption("line");
  await expect(
    page
      .getByRole("region", { name: "Agent output" })
      .locator(".browser-chart svg"),
  ).toHaveCount(1);
  await expect(
    page.getByRole("tab", { name: "Web", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "Desktop", exact: true }),
  ).toHaveCount(0);
  expect(f.errors).toEqual([]);
});

test("desktop development opens directly to the worker desktop and keeps it on mobile", async ({
  page,
  context,
}) => {
  const f = await conversationFixture(page);
  f.item.kind = "desktop";
  f.apps.push({
    id: "service_web",
    state: "active",
    ready: true,
    application: { kind: "web", port: 4173 },
  });
  const portRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/ports"))
      portRequests.push(request.url());
  });
  await context.route(
    "http://preview-0123456789abcdef0123456789abcdef.localhost:4173/**",
    (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<h1>Desktop connected</h1>",
      }),
  );
  await page.goto("/app/projects/A/work");
  await page.getByLabel("Work profile").selectOption({
    label: "Desktop App Development",
  });
  await chooseWorker(page);
  await page
    .getByLabel("Model", { exact: true })
    .selectOption({ label: "worker-model · Codex" });
  await page
    .getByRole("button", { name: "Create thread", exact: true })
    .click();
  await expect(
    page
      .getByRole("complementary", { name: "Preview workspace" })
      .getByText("Workspace desktop", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "Desktop", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("combobox", { name: "Preview application" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Desktop is stopped" }),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: "Web", exact: true })).toHaveCount(
    0,
  );
  expect(f.posts.find((p) => p.path === "/ui-api/work-items")?.body.kind).toBe(
    "desktop",
  );
  await page.getByRole("button", { name: "Start worker desktop" }).click();
  await expect(
    page.frameLocator('iframe[title="Workspace desktop"]').getByRole("heading"),
  ).toHaveText("Desktop connected");
  const desktopPane = page.getByRole("complementary", {
    name: "Preview workspace",
  });
  const desktopFrame = page.locator('iframe[title="Workspace desktop"]');
  const desktopURL = await desktopFrame.getAttribute("src");
  await desktopPane.getByRole("button", { name: "Enter fullscreen" }).click();
  await expect(desktopPane.and(page.locator(":fullscreen"))).toBeVisible();
  await desktopPane.getByRole("button", { name: "Exit fullscreen" }).click();
  await expect(desktopPane.and(page.locator(":fullscreen"))).toHaveCount(0);
  await expect(desktopFrame).toHaveAttribute("src", desktopURL!);
  expect(
    f.posts.find((p) => p.path.endsWith("/applications"))?.body.application,
  ).toEqual({
    kind: "desktop",
    directory: ".",
    command: "workbench-desktop",
    port: 6080,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await selectThreadView(page, "Conversation");
  await expect(
    page.getByRole("complementary", { name: "Preview workspace" }),
  ).toBeHidden();
  await selectThreadView(page, "Workspace");
  await expect(
    page.frameLocator('iframe[title="Workspace desktop"]').getByRole("heading"),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(portRequests).toEqual([]);
  expect(f.errors).toEqual([]);

  const iframe = page.locator('iframe[title="Workspace desktop"]');
  const connectedURL = await iframe.getAttribute("src");
  f.state.applicationsError = 503;
  await page.waitForResponse(
    (res) => res.url().endsWith("/applications") && res.status() === 503,
  );
  await expect(iframe).toHaveAttribute("src", connectedURL!);
  f.state.applicationsError = 0;
  await page.waitForResponse(
    (res) => res.url().endsWith("/applications") && res.ok(),
  );
  await expect(iframe).toHaveAttribute("src", connectedURL!);

  const opened = page.waitForEvent("popup");
  await previewTool(page, "Open preview in new tab");
  const separated = await opened;
  await expect(separated.getByRole("heading")).toHaveText("Desktop connected");
  await expect(iframe).toHaveCount(0);
  await page
    .getByRole("button", { name: "Return desktop to this tab" })
    .click();
  await expect(iframe.contentFrame().getByRole("heading")).toHaveText(
    "Desktop connected",
  );
  await separated.close();
  f.state.applicationsError = 403;
  await expect(iframe).toHaveCount(0, { timeout: 10000 });
});

test("preview selection adds a draft only from the selected frame and reload renews the connection", async ({
  page,
  context,
}) => {
  const f = await conversationFixture(page, "draft");
  await context.route(
    "http://preview-0123456789abcdef0123456789abcdef.localhost:4173/**",
    (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<button id="hero">Build something</button><script>let nonce='';addEventListener('message',e=>{if(e.data.type==='workbench-select')nonce=e.data.nonce});document.querySelector('button').onclick=()=>parent.postMessage({type:'workbench-selection',nonce,selector:'#hero',text:'Build something',path:'/'},'http://127.0.0.1:4173')</script>`,
      }),
  );
  await page.goto("/app/projects/A/work?work=work_one");
  await page.getByRole("button", { name: "Start task", exact: true }).click();
  f.finish();
  await expect(page.getByText(f.state.reply, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Workspace", exact: true }).click();
  if (
    !(await page
      .getByRole("button", { name: "Preview options", exact: true })
      .isVisible())
  )
    await conversationTool(page, "Preview");
  await previewTool(page, "Preview settings and logs");
  await page
    .getByRole("button", { name: "Start preview", exact: true })
    .click();
  const frame = page.frameLocator('iframe[title="Application preview"]');
  await expect(frame.getByRole("button")).toBeVisible();
  const previewPane = page.getByRole("complementary", {
    name: "Preview workspace",
  });
  await previewPane.getByRole("button", { name: "Enter fullscreen" }).click();
  await expect(previewPane.and(page.locator(":fullscreen"))).toBeVisible();
  await previewTool(page, "Select element to change");
  await page.evaluate(() =>
    window.postMessage(
      {
        type: "workbench-selection",
        nonce: "forged",
        selector: "#attack",
        text: "untrusted",
        path: "/",
      },
      location.origin,
    ),
  );
  await expect(page.getByLabel("Message to your agent")).toHaveValue("");
  await frame.getByRole("button").click();
  await expect(previewPane.and(page.locator(":fullscreen"))).toHaveCount(0);
  await expect(page.getByLabel("Message to your agent")).toHaveValue(
    'Change #hero on / ("Build something"): ',
  );
  await expect(page.getByLabel("Message to your agent")).toBeFocused();
  expect(f.posts.filter((p) => p.path.endsWith("/continue"))).toHaveLength(0);
  const renewed = page.waitForRequest(
    (r) => r.url().endsWith("/connect") && r.method() === "POST",
  );
  await page
    .getByRole("button", { name: "Reload preview", exact: true })
    .click();
  expect((await renewed).postDataJSON()).toEqual({ embedded: true });
  await expect(frame.getByRole("button")).toBeVisible();
  expect(f.errors).toEqual([]);
});

test("application logs have room to debug, pause updates, filter and draft an agent request", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  f.apps.push({
    id: "service_failed",
    state: "stopped",
    ready: false,
    application: { directory: "my-app", command: "npm run dev", port: 4173 },
    logs: "Starting server\nError: address already in use\n  at listen (server.js:42)",
  });
  await page.goto("/app/projects/A/work?work=work_one");
  await page.getByRole("button", { name: "Start task", exact: true }).click();
  f.finish();
  await expect(page.getByText(f.state.reply, { exact: true })).toBeVisible();
  await conversationTool(page, "Preview");
  await previewTool(page, "Application logs");
  const dialog = page.getByRole("dialog", {
    name: "Application logs",
    exact: true,
  });
  const output = dialog.getByLabel("Application log output");
  const bounds = await dialog.boundingBox();
  const viewport = page.viewportSize()!;
  expect(bounds!.width).toBeGreaterThan(viewport.width * 0.85);
  expect((await output.boundingBox())!.height).toBeGreaterThan(250);
  await expect(dialog.getByText("npm run dev", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Pause", exact: true }).click();
  f.apps[0].logs += "\nNEW: connection refused";
  // Wait for an actual polling response; the frozen snapshot must stay unchanged.
  await page.waitForResponse(
    (r) => r.url().endsWith("/applications") && r.request().method() === "GET",
  );
  await expect(output).not.toContainText("NEW:");
  await dialog.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(output).toContainText("NEW: connection refused");
  await dialog.getByLabel("Filter log lines").fill("address");
  await expect(output).toHaveText("Error: address already in use");
  await dialog.getByRole("button", { name: "Wrap", exact: true }).click();
  await expect(output).not.toHaveClass(/is-wrapped/);
  const downloading = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Download", exact: true }).click();
  expect((await downloading).suggestedFilename()).toBe("service_failed.log");
  await page.setViewportSize({ width: 320, height: 740 });
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  expect((await output.boundingBox())!.height).toBeGreaterThan(150);
  await dialog
    .getByRole("button", { name: "Ask agent to debug", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel("Message to your agent")).toHaveValue(
    /Error: address already in use/,
  );
  await expect(page.getByLabel("Message to your agent")).toHaveValue(
    /Command: npm run dev/,
  );
  await expect(page.getByLabel("Message to your agent")).toBeFocused();
  expect(f.posts.filter((p) => p.path.endsWith("/continue"))).toHaveLength(0);
  expect(f.errors).toEqual([]);
});

test("detects an agent-started web app and keeps it connected when preview is collapsed", async ({
  page,
  context,
}) => {
  const f = await conversationFixture(page, "draft");
  f.ports.push({ port: 3000, listener: "listener_live" });
  await context.route(
    "http://preview-0123456789abcdef0123456789abcdef.localhost:4173/**",
    (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<h1>Agent app on 3000</h1>",
      }),
  );
  await page.goto("/app/projects/A/work?work=work_one");
  await conversationTool(page, "Preview");
  const frame = page.frameLocator('iframe[title="Application preview"]');
  await expect(frame.getByRole("heading")).toHaveText("Agent app on 3000");
  expect(
    f.posts.find((p) => p.path.endsWith("/applications"))?.body.application,
  ).toMatchObject({ kind: "forward", port: 3000, listener: "listener_live" });
  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(
    page.getByRole("complementary", { name: "Preview workspace" }),
  ).toBeHidden();
  await expect(
    page.getByRole("separator", { name: "Resize conversation and preview" }),
  ).toBeHidden();
  await expect(page.getByRole("region", { name: "Agent output" })).toHaveCount(
    0,
  );
  await conversationTool(page, "Preview");
  await expect(frame.getByRole("heading")).toBeVisible();
  expect(f.posts.filter((p) => p.path.endsWith("/applications"))).toHaveLength(
    1,
  );
  f.apps[0].state = "revoked";
  await conversationTool(page, "Preview");
  await expect(
    page.getByRole("button", { name: "Open detected app" }),
  ).toBeVisible();
  expect(f.posts.filter((p) => p.path.endsWith("/applications"))).toHaveLength(
    1,
  );
  await page.getByRole("button", { name: "Open detected app" }).click();
  await expect(frame.getByRole("heading")).toBeVisible();
  expect(f.posts.filter((p) => p.path.endsWith("/applications"))).toHaveLength(
    2,
  );
  expect(f.errors).toEqual([]);
});

test("preview asks the agent to launch inside the workspace", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  await page.goto("/app/projects/A/work?work=work_one");
  await page.getByRole("button", { name: "Start task", exact: true }).click();
  f.finish();
  await conversationTool(page, "Preview");
  await page
    .getByRole("button", { name: "Ask agent to run app", exact: true })
    .click();
  await expect(page.getByLabel("Message to your agent")).toHaveValue(
    /inside the workspace using workbench-preview/,
  );
  await expect(page.getByLabel("Message to your agent")).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(f.posts.filter((p) => p.path.endsWith("/continue"))).toHaveLength(0);
});

test("renders a generated SVG in the reply without an empty chart panel or executing SVG scripts", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  f.state.reply =
    "Disk has **7.36 GiB available**.\n\n![Disk space visualization](outputs/disk-space.svg)\n\n![Blocked](../secret.svg)";
  let imageRequests = 0;
  await page.route("**/ui-api/work-items/work_one/image", async (route) => {
    imageRequests++;
    expect(route.request().postDataJSON()).toEqual({
      project_id: "A",
      attempt_id: "attempt_1",
      path: "outputs/disk-space.svg",
    });
    await route.fulfill({
      json: {
        path: "outputs/disk-space.svg",
        content: Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200"><script>parent.alert("unsafe")</script><rect width="580" height="80" fill="#43b581"/><text y="130">7.36 GiB available</text></svg>',
        ).toString("base64"),
      },
    });
  });
  const dialogs: string[] = [];
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    void d.dismiss();
  });
  await page.goto("/app/projects/A/work?work=work_one");
  await page.getByRole("button", { name: "Start task", exact: true }).click();
  f.finish();
  const img = page.getByRole("img", { name: "Disk space visualization" });
  await expect(img).toBeVisible();
  await expect
    .poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth))
    .toBe(600);
  await expect(page.locator(".message-markdown strong")).toHaveText(
    "7.36 GiB available",
  );
  await expect(
    page.getByText("Explore the results", { exact: true }),
  ).toHaveCount(0);
  expect(dialogs).toEqual([]);
  const loadedRequests = imageRequests;
  const loadedImage = await img.getAttribute("src");
  await page.waitForResponse(
    (r) => r.url().endsWith("/applications") && r.request().method() === "GET",
  );
  expect(imageRequests).toBe(loadedRequests);
  await expect(img).toHaveAttribute("src", loadedImage!);
  for (const width of [1920, 1280, 940, 390]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  expect(f.errors).toEqual([]);
});

test("preview keeps its status card through a failed check and retry until the app is ready", async ({
  page,
  context,
}) => {
  const f = await conversationFixture(page, "draft");
  f.state.applicationsError = 503;
  await context.route(
    "http://preview-0123456789abcdef0123456789abcdef.localhost:4173/**",
    (route) =>
      route.fulfill({ contentType: "text/html", body: "Live preview" }),
  );
  await page.goto("/app/projects/A/work?work=work_one");
  await conversationTool(page, "Preview");
  const card = page.locator(".preview-recovery");
  const heading = card.getByRole("heading", { name: "Preview unavailable" });
  const retry = card.getByRole("button", { name: "Try again", exact: true });
  await expect(retry).toBeVisible();

  const app = {
    id: "service_live",
    state: "active",
    ready: false,
    application: { directory: "app", port: 3000, command: "serve" },
  };
  let finishCheck!: () => void;
  const pendingCheck = new Promise<void>((resolve) => {
    finishCheck = resolve;
  });
  await page.route(
    "**/ui-api/workspaces/ws_one/applications",
    async (route) => {
      await pendingCheck;
      await route.fulfill({ json: { items: [app] } });
    },
  );
  try {
    await retry.click();
    await expect(heading).toBeVisible();
    await expect(
      card.getByRole("button", { name: "Checking…", exact: true }),
    ).toBeDisabled();
    await expect(card.getByRole("status")).toHaveText(
      "Checking for running applications…",
    );
    await expect(card.getByText("Support details")).toBeVisible();
  } finally {
    finishCheck();
  }
  await expect(card.getByRole("status")).toHaveText(
    "Waiting for the app to respond…",
  );
  await expect(heading).toBeVisible();
  app.ready = true;
  await expect(
    page.frameLocator('iframe[title="Application preview"]').locator("body"),
  ).toHaveText("Live preview");
  await expect(card).toHaveCount(0);
});

test("refreshes web preview when a run completes, preserves it during work, and clears a stopped app", async ({
  page,
  context,
}) => {
  const f = await conversationFixture(page, "draft");
  f.apps.push({
    id: "service_live",
    state: "active",
    ready: true,
    application: { directory: "app", port: 3000, command: "serve" },
  });
  let version = "Before change";
  let loads = 0;
  await context.route(
    "http://preview-0123456789abcdef0123456789abcdef.localhost:4173/**",
    (route) => {
      loads++;
      return route.fulfill({
        contentType: "text/html",
        body: `<h1>${version}</h1>`,
      });
    },
  );
  await page.goto("/app/projects/A/work?work=work_one");
  await conversationTool(page, "Preview");
  const frame = page.frameLocator('iframe[title="Application preview"]');
  await expect(frame.getByRole("heading")).toHaveText("Before change");
  await page.getByRole("button", { name: "Start task", exact: true }).click();
  expect(loads).toBe(1);
  version = "After agent change";
  f.finish();
  await expect(frame.getByRole("heading")).toHaveText("After agent change");
  const afterFirstRun = loads;
  await page.getByLabel("Message to your agent").fill("One more change");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Stop task", exact: true }),
  ).toBeVisible();
  expect(loads).toBe(afterFirstRun);
  f.apps[0].state = "revoked";
  f.finish();
  await expect(page.locator('iframe[title="Application preview"]')).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("heading", { name: "Preview unavailable" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Restart preview", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Workspace" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Reconnect preview" }),
  ).toHaveCount(0);
  expect(f.errors).toEqual([]);
});

test("explores agent-supplied data in the browser and drafts a question about a selected row", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  const spec = {
    version: 1,
    title: "Workspace storage",
    type: "donut",
    x: "category",
    y: ["bytes"],
    unit: "bytes",
    data: [
      { category: "Used", bytes: 1024 },
      { category: "Available", bytes: 8192 },
      { category: "Reserved", bytes: 512 },
    ],
  };
  f.state.reply =
    "Here are the measured values.\n\n```workbench-chart\n" +
    JSON.stringify(spec) +
    "\n```";
  await page.goto("/app/projects/A/work?work=work_one");
  await page.getByRole("button", { name: "Start task", exact: true }).click();
  f.finish();
  const chart = page.getByRole("region", {
    name: "Workspace storage",
    exact: true,
  });
  await expect(chart.locator(".browser-chart svg")).toHaveCount(1);
  await expect(chart.getByText("3 of 3 rows", { exact: true })).toBeVisible();
  await chart.getByRole("button", { name: "Explore", exact: true }).click();
  await chart.getByLabel("Chart type").selectOption("bar");
  await chart.getByLabel("Filter chart rows").fill("Available");
  await expect(chart.getByText("1 of 3 rows", { exact: true })).toBeVisible();
  await chart.getByRole("button", { name: "Data", exact: true }).click();
  await expect(
    chart.getByRole("cell", { name: "8192", exact: true }),
  ).toBeVisible();
  await chart
    .getByRole("button", { name: "Inspect row 1", exact: true })
    .click();
  await chart
    .getByRole("button", { name: "Ask agent about this", exact: true })
    .click();
  await expect(page.getByLabel("Message to your agent")).toHaveValue(
    /Workspace storage.*Available.*8192/,
  );
  await expect(page.getByLabel("Message to your agent")).toBeFocused();
  expect(f.posts.filter((p) => p.path.endsWith("/continue"))).toHaveLength(0);
  await chart.getByRole("button", { name: "Export chart" }).click();
  const downloaded = page.waitForEvent("download");
  await page
    .getByRole("menuitem", { name: "Filtered rows (CSV)", exact: true })
    .click();
  expect((await downloaded).suggestedFilename()).toBe("chart-data.csv");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(f.errors).toEqual([]);
});

test("reads a linked workspace dataset without requiring a server or retained image", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  f.state.reply = "[Explore experiments](outputs/experiments.chart.json)";
  let reads = 0;
  await page.route("**/ui-api/work-items/work_one/data", async (route) => {
    reads++;
    expect(route.request().postDataJSON()).toEqual({
      project_id: "A",
      attempt_id: "attempt_1",
      path: "outputs/experiments.chart.json",
    });
    const spec = {
      version: 1,
      title: "Experiment results",
      type: "line",
      x: "trial",
      y: ["baseline", "revision"],
      data: [
        { trial: "A", baseline: 72, revision: 86 },
        { trial: "B", baseline: 75, revision: 88 },
      ],
    };
    return route.fulfill({
      json: { content: Buffer.from(JSON.stringify(spec)).toString("base64") },
    });
  });
  await page.goto("/app/projects/A/work?work=work_one");
  await page.getByRole("button", { name: "Start task", exact: true }).click();
  f.finish();
  const chart = page.getByRole("region", {
    name: "Experiment results",
    exact: true,
  });
  await expect(chart.locator(".browser-chart svg")).toHaveCount(1);
  await chart.getByRole("button", { name: "Explore", exact: true }).click();
  await chart
    .getByRole("checkbox", { name: "revision", exact: true })
    .uncheck();
  await expect(
    chart.getByRole("img", { name: "baseline by trial", exact: true }),
  ).toBeVisible();
  const count = reads;
  await page.waitForResponse(
    (r) => r.url().endsWith("/applications") && r.request().method() === "GET",
  );
  expect(reads).toBe(count);
  expect(f.posts.filter((p) => p.path.endsWith("/applications"))).toHaveLength(
    0,
  );
  expect(f.errors).toEqual([]);
});

test("thread list shows types and can be hidden and restored", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  f.item.kind = "software";
  f.item.specification_path = "work-requests/original.md";
  const second = {
    ...f.item,
    id: "work_two",
    kind: "desktop",
    specification_path: "work-requests/second.md",
  };
  const third = {
    ...f.item,
    id: "work_three",
    kind: "data-science",
    specification_path: "work-requests/third.md",
  };
  await page.route("**/ui-api/work-items?project_id=A", (route) =>
    route.fulfill({ json: { items: [f.item, second, third] } }),
  );
  await page.route("**/ui-api/work-items/work_two?project_id=A", (route) =>
    route.fulfill({ json: second }),
  );
  await page.route(
    "**/ui-api/work-items/*/instruction?project_id=A*",
    (route) => {
      const id = new URL(route.request().url()).pathname.split("/").at(-2);
      const requests = {
        work_one: "Build a photo gallery",
        work_two: "Fix the login form",
        work_three:
          "Selected dataset for this request: dataset_abcd.\n\nCompare monthly totals",
      };
      return route.fulfill({
        json: {
          project_id: "A",
          work_item_id: id,
          instruction:
            "Workbench presentation: interactive-v1.\nChart support.\n\nCurrent request:\n" +
            requests[id as keyof typeof requests],
        },
      });
    },
  );
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/app/projects/A/work");
  const list = page.getByRole("complementary", { name: "Threads" });
  for (const name of ["Expand sidebar", "Collapse sidebar"]) {
    await page.getByRole("button", { name, exact: true }).click();
    await expect(list).toBeInViewport();
    await expect(
      page.getByRole("link", { name: "Settings", exact: true }),
    ).toBeInViewport();
  }
  const gallery = list.getByRole("button", { name: "Build a photo gallery" });
  for (const [name, type] of [
    ["Build a photo gallery", "Web"],
    ["Fix the login form", "Desktop"],
    ["Compare monthly totals", "Research"],
  ]) {
    const row = list.getByRole("button", { name });
    await expect(row).toBeVisible();
    await expect(row).toHaveAccessibleName(/#.*Codex.*Draft/);
    await expect(row).toHaveAccessibleDescription(type + ". Research worker");
    await expect(row.getByText(type, { exact: true })).toHaveCount(0);
    await expect(row.getByText("Draft", { exact: true })).toBeVisible();
  }
  const resize = page.getByRole("separator", { name: "Resize thread list" });
  await resize.press("Home");
  await expect(resize).toHaveAttribute("aria-valuenow", "200");
  await page.getByRole("textbox", { name: "Search threads" }).fill("gallery");
  await expect(
    list.getByRole("button", { name: "Fix the login form" }),
  ).toHaveCount(0);
  await list.getByRole("button", { name: "Build a photo gallery" }).click();
  await expect(
    page.getByRole("heading", { name: "Build a photo gallery", exact: true }),
  ).toBeVisible();
  await list.getByRole("button", { name: "Clear filters" }).click();
  const collapsed = page.getByRole("complementary", {
    name: "Thread panel",
    exact: true,
  });
  const show = collapsed.getByRole("button", { name: "Show thread panel" });
  const hide = list.getByRole("button", { name: "Hide thread panel" });
  const create = list.getByRole("button", { name: "New thread" });
  const session = page.getByRole("region", { name: "Work conversation" });
  const dockedWidth = (await session.boundingBox())!.width;
  await hide.click();
  await expect(show).toBeFocused();
  await expect(list).toBeHidden();
  const compactGallery = collapsed.getByRole("button", {
    name: "Build a photo gallery",
  });
  const compactDesktop = collapsed.getByRole("button", {
    name: "Fix the login form",
  });
  await compactGallery.hover();
  await expect(page.getByRole("tooltip")).toContainText("Web. Draft");
  await expect(compactGallery).toHaveAttribute("aria-pressed", "true");
  await expect(compactDesktop.locator(".thread-type-icon svg")).toBeVisible();
  await compactDesktop.click();
  await expect(compactDesktop).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("heading", { name: "Fix the login form", exact: true }),
  ).toBeVisible();
  await compactGallery.click();
  await expect(compactGallery).toHaveAttribute("aria-pressed", "true");
  expect((await session.boundingBox())!.width).toBeGreaterThan(dockedWidth);
  await page.getByRole("button", { name: "Workspace", exact: true }).click();
  await expect(list).toBeHidden();
  await page.reload();
  await expect(show).toHaveAttribute("aria-expanded", "false");
  await show.click();
  await expect(hide).toBeFocused();
  await expect(resize).toHaveAttribute("aria-valuenow", "200");

  await page.setViewportSize({ width: 1366, height: 650 });
  await expect(hide).toBeHidden();
  const switchThread = page.getByRole("button", { name: "Switch thread" });
  await compactDesktop.click();
  await expect(compactDesktop).toHaveAttribute("aria-pressed", "true");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(compactGallery).toHaveCount(0);
  const phoneBar = page.locator(".thread-mobile-bar");
  await expect(phoneBar.getByRole("heading")).toBeVisible();
  await expect(
    phoneBar.getByRole("button", { name: "Task settings" }),
  ).toBeInViewport({ ratio: 1 });
  expect((await session.boundingBox())!.width).toBe(390);
  await switchThread.click();
  await expect(gallery).toBeVisible();
  await expect(create).toBeInViewport();
  await create.click();
  await expect(
    page.getByRole("heading", { name: "New thread", exact: true }),
  ).toBeVisible();
  await expect(switchThread).toBeFocused();
  await expect(compactGallery).toHaveCount(0);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await expect(hide).toBeVisible();
  await expect(resize).toHaveAttribute("aria-valuenow", "200");
  expect(f.errors).toEqual([]);
});

test("large thread lists load on demand and search every title with honest failure recovery", async ({
  page,
}) => {
  const f = await conversationFixture(page);
  const items = Array.from({ length: 60 }, (_, index) => ({
    ...f.item,
    id: `work_${String(index).padStart(3, "0")}`,
    specification_path: `work-requests/${index}.md`,
  }));
  await page.route("**/ui-api/work-items?project_id=A", (route) =>
    route.fulfill({ json: { items } }),
  );
  const reads: string[] = [];
  let active = 0,
    maximum = 0,
    failLast = true;
  await page.route(
    "**/ui-api/work-items/*/instruction?project_id=A*",
    async (route) => {
      const id = new URL(route.request().url()).pathname.split("/").at(-2)!;
      reads.push(id);
      maximum = Math.max(maximum, ++active);
      await new Promise((resolve) => setTimeout(resolve, 25));
      active--;
      if (id === "work_059" && failLast)
        return route.fulfill({
          status: 503,
          json: { error: "INSTRUCTION_UNAVAILABLE" },
        });
      return route.fulfill({
        json: {
          project_id: "A",
          work_item_id: id,
          instruction:
            id === "work_050"
              ? "Unique far review"
              : id === "work_059"
                ? "Unique far reconciliation"
                : `Routine request ${id}`,
        },
      });
    },
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/app/projects/A/work");
  const rail = page.locator("#thread-sidebar");
  await expect(
    rail.getByRole("button", { name: "Routine request work_019" }),
  ).toBeVisible();
  expect(reads).toHaveLength(20);
  await expect(rail.locator(".conversation-work-item")).toHaveCount(20);
  await expect(
    rail.getByText("Showing 20 of 60 threads", { exact: true }),
  ).toBeVisible();
  await rail.getByRole("button", { name: "Show more threads" }).click();
  await expect(
    rail.getByRole("button", { name: "Routine request work_039" }),
  ).toBeVisible();
  expect(reads).toHaveLength(40);
  await expect(rail.locator(".conversation-work-item")).toHaveCount(40);
  await rail
    .getByRole("textbox", { name: "Search threads" })
    .fill(" Unique far ");
  await expect(rail.getByText(/Searching thread titles/)).toBeVisible();
  await expect(rail.getByText("No threads match these filters.")).toHaveCount(
    0,
  );
  await expect(
    rail.getByText(/Search results may be incomplete/),
  ).toBeVisible();
  await expect(
    rail.getByRole("button", { name: "Unique far review" }),
  ).toBeVisible();
  await expect(
    rail.getByRole("button", { name: "Retry titles" }),
  ).toBeEnabled();
  expect(new Set(reads).size).toBe(items.length);
  expect(maximum).toBeLessThanOrEqual(4);
  await expect(
    rail.getByText("Showing 1 of 1 available match", { exact: true }),
  ).toBeVisible();
  for (const [width, theme] of [
    [1440, "dark"],
    [320, "light"],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    const toggle = page.getByRole("button", {
      name: `Switch to ${theme} theme`,
      exact: true,
    });
    if (await toggle.count()) await toggle.click();
    if (width === 320)
      await page
        .getByRole("button", { name: "Switch thread", exact: true })
        .click();
    const panel =
      width === 320
        ? page.getByRole("dialog", { name: "Threads", exact: true })
        : rail;
    await expect(
      panel.getByRole("button", { name: "Retry titles", exact: true }),
    ).toBeVisible();
    if (width === 320)
      expect(
        (await panel
          .getByRole("button", { name: "Retry titles", exact: true })
          .boundingBox())!.height,
      ).toBeGreaterThanOrEqual(44);
    await checkAccessibility(page, `${theme} thread search at ${width}px`);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    if (width === 320) await page.keyboard.press("Escape");
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  failLast = false;
  await rail.getByRole("button", { name: "Retry titles" }).click();
  await expect(
    rail.getByRole("button", {
      name: "Unique far reconciliation",
    }),
  ).toBeVisible();
  await expect(rail.getByText(/Search results may be incomplete/)).toHaveCount(
    0,
  );
  await expect(
    rail.getByText("Showing 2 of 2 matches", { exact: true }),
  ).toBeVisible();
  await rail.getByRole("button", { name: "Clear filters" }).click();
  await expect(rail.locator(".conversation-work-item")).toHaveCount(20);
  expect(f.posts).toEqual([]);
  expect(f.errors).toEqual([]);
});

test("threads keep the first prompt as their title until renamed", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  f.item.specification_path = "work-requests/revision.md";
  f.addRun();
  f.addRun("attempt_1");
  f.finish();
  const firstPrompt = "Investigate the experiment.";
  f.state.request = "Try again.";
  await page.route("**/instruction?project_id=A&revision=first", (route) =>
    route.fulfill({
      json: {
        project_id: "A",
        work_item_id: f.item.id,
        instruction: firstPrompt,
      },
    }),
  );
  const card = {
    id: f.item.id,
    project_id: "A",
    stage: "review",
    revision: 0,
    title: "",
    work: f.item,
  };
  await page.route("**/board?project_id=A", (route) =>
    route.fulfill({ json: { items: [card] } }),
  );
  await page.route("**/board/work_one", (route) => {
    const body = route.request().postDataJSON();
    expect(body).toEqual({
      project_id: "A",
      revision: 0,
      title: "Experiment results",
    });
    card.title = body.title;
    card.revision++;
    return route.fulfill({ json: card });
  });
  await page.setViewportSize({ width: 2000, height: 1000 });
  await page.goto("/app/projects/A/work?work=work_one");
  await expect(page.getByRole("heading", { name: firstPrompt })).toBeVisible();
  await page
    .locator(".conversation-heading-title")
    .getByRole("button", { name: "Edit shared task title" })
    .click();
  const input = page.getByRole("textbox", { name: "Shared task title" });
  await expect(input).toHaveValue("");
  await input.fill("  ");
  await expect(page.getByRole("button", { name: "Save title" })).toBeDisabled();
  await input.fill("  Experiment results  ");
  await input.press("Enter");
  const heading = page.getByRole("heading", { name: "Experiment results" });
  await expect(heading).toBeVisible();
  f.addRun("attempt_2");
  f.state.request = "One more change.";
  f.item.specification_path = "work-requests/follow-up.md";
  f.item.specification_digest = "c".repeat(64);
  await page.reload();
  await expect(heading).toBeVisible();
  const rail = page.locator("#thread-sidebar");
  await rail.getByRole("textbox", { name: "Search threads" }).fill("results");
  await expect(
    rail.getByRole("button", { name: /Experiment results/ }),
  ).toBeVisible();
  expect(f.errors).toEqual([]);
});

test("finishing a run keeps messages and expanded tools mounted during the last history read", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  const attempt = f.addRun();
  let waiting = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/attempts/attempt_1/history?*", async (route) => {
    if (attempt.state === "awaiting_review") {
      waiting = true;
      await gate;
    }
    await route.fallback();
  });
  await page.goto("/app/projects/A/work?work=work_one");
  const feed = page.locator(".conversation-feed");
  const message = feed.getByText(f.state.request, { exact: true });
  await expect(message).toBeVisible();
  await message.evaluate((el) => el.setAttribute("data-retained", "yes"));
  const tools = feed.locator(".conversation-activity");
  await tools.locator("summary").first().click();
  await expect(tools).toHaveAttribute("open", "");
  f.finish();
  try {
    await expect.poll(() => waiting).toBe(true);
    await expect(feed.locator(".conversation-live")).toHaveCount(0);
    await expect(message).toHaveAttribute("data-retained", "yes", {
      timeout: 1000,
    });
    await expect(feed.getByText("Loading recorded activity…")).toHaveCount(0);
  } finally {
    release();
  }
  await expect(feed.getByText(f.state.reply, { exact: true })).toHaveCount(1);
  await expect(tools).toHaveAttribute("open", "");
  await expect(message).toHaveAttribute("data-retained", "yes");
  expect(f.errors).toEqual([]);
});

test("a sent follow-up stays visible from its receipt through delayed worker history", async ({
  page,
}) => {
  const f = await conversationFixture(page, "awaiting_review");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let waiting = false;
  await page.route("**/attempts/attempt_2/history?*", async (route) => {
    waiting = true;
    await gate;
    await route.fallback();
  });
  let accepted = false;
  await page.route("**/work-items/work_one/continue", async (route) => {
    const body = route.request().postDataJSON();
    const a = f.addRun(body.expected_attempt_id, body.instruction);
    a.task_id = "";
    a.state = "queued";
    f.item.state = "queued";
    accepted = true;
    await route.fulfill({ status: 202, json: a });
  });
  await page.goto("/app/projects/A/work?work=work_one");
  const feed = page.locator(".conversation-feed");
  const previous = feed.getByText(f.state.reply, { exact: true });
  await expect(previous).toBeVisible();
  await previous.evaluate((el) => el.setAttribute("data-retained", "yes"));
  const question = "Compare the results with yesterday.";
  const message = feed.getByText(question, { exact: true });
  const input = page.getByLabel("Message to your agent");
  await input.fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  try {
    await expect.poll(() => accepted).toBe(true);
    await expect(input).toHaveValue("");
    await expect(message).toBeVisible({ timeout: 1500 });
    await expect(previous).toHaveAttribute("data-retained", "yes");
    await input.fill("Save this unsent draft.");
    Object.assign(f.attempts[1], { state: "running", task_id: "task_2" });
    f.item.state = "running";
    await expect.poll(() => waiting).toBe(true);
    await expect(message).toHaveCount(1);
    await expect(feed.getByText("Loading recorded activity…")).toHaveCount(0);
  } finally {
    release();
  }
  await expect(feed.locator(".conversation-activity")).toHaveCount(2);
  await expect(message).toHaveCount(1);
  await expect(previous).toHaveAttribute("data-retained", "yes");
  await expect(input).toHaveValue("Save this unsent draft.");
  expect(f.errors).toEqual([]);
});

test("shows streamed progress before work ends and falls back to recorded history", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  const attempt = f.addRun();
  const progress = "I’m checking the recorded results.";
  await page.route("**/history/events?*", (route) => {
    expect(new URL(route.request().url()).searchParams.get("after")).toBe("2");
    const data = {
      project_id: "A",
      workspace_id: attempt.workspace_id,
      page: {
        records: [
          {
            id: "hist_progress",
            seq: 3,
            episode_id: attempt.task_id,
            at: attempt.created_at,
            captured_at: attempt.created_at,
            source: "codex",
            kind: "assistant.progress",
            content: progress,
            capture_scope: "live",
          },
        ],
        schema_version: 1,
        next_before: 0,
        high_watermark: 3,
        bytes_used: 100,
        capture_limited: false,
      },
    };
    return route.fulfill({
      contentType: "text/event-stream",
      body: `id: 3\nevent: history\ndata: ${JSON.stringify(data)}\n\nevent: unavailable\ndata: {}\n\n`,
    });
  });
  await page.goto("/app/projects/A/work?work=work_one");
  await expect(page.getByText(progress, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop task" })).toBeVisible();
  f.finish();
  await expect(page.getByText(f.state.reply, { exact: true })).toBeVisible();
  await expect(page.getByText(progress, { exact: true })).toHaveCount(1);
  expect(f.errors).toEqual([]);
});

test("reading older activity preserves position and only new records announce new activity", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  f.item.state = "running";
  f.item.latest_attempt_id = "attempt_long";
  f.attempts.push({
    id: "attempt_long",
    work_item_id: f.item.id,
    workspace_id: "ws_one",
    task_id: "task_long",
    state: "running",
    created_at: f.item.created_at,
    updated_at: f.item.updated_at,
    artifacts: [],
  });
  let latest = 60;
  const record = (seq: number) => ({
    id: `record_${seq}`,
    seq,
    episode_id: "task_long",
    at: f.item.created_at,
    captured_at: f.item.created_at,
    source: "codex",
    kind: "assistant.message",
    content:
      `Recorded update ${seq}.\n\n` +
      "Detailed findings remain readable while the task continues. ".repeat(6),
    capture_scope: "live",
  });
  await page.route(
    "**/ui-api/work-items/work_one/attempts/*/history?*",
    (route) => {
      const params = new URL(route.request().url()).searchParams;
      const after = Number(params.get("after"));
      const older = params.has("before");
      const first = older ? 1 : after ? after + 1 : 21;
      const last = older ? 20 : latest;
      return route.fulfill({
        json: {
          project_id: "A",
          workspace_id: "ws_one",
          page: {
            records: Array.from(
              { length: Math.max(0, last - first + 1) },
              (_, i) => record(first + i),
            ),
            next_before: older ? 0 : 21,
            high_watermark: latest,
            schema_version: 1,
            bytes_used: 100,
            capture_limited: false,
          },
        },
      });
    },
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/app/projects/A/work?work=work_one");
  const feed = page.locator(".conversation-feed");
  await expect(feed.locator(".conversation-message")).toHaveCount(40);
  await feed.evaluate((element) => {
    element.scrollTop = 0;
    element.dispatchEvent(new Event("scroll"));
  });
  await page
    .getByRole("button", { name: "Load earlier activity", exact: true })
    .click();
  await expect(feed.locator(".conversation-message")).toHaveCount(60);
  await expect(
    page.getByRole("button", { name: "New activity", exact: true }),
  ).toHaveCount(0);
  await feed.evaluate((element) => {
    element.scrollTop = 600;
    element.dispatchEvent(new Event("scroll"));
  });
  const readingPosition = await feed.evaluate((element) => element.scrollTop);
  latest = 63;
  await expect(
    page.getByRole("button", { name: "New activity", exact: true }),
  ).toBeVisible({ timeout: 10000 });
  expect(await feed.evaluate((element) => element.scrollTop)).toBe(
    readingPosition,
  );
  await expect(feed.locator(".conversation-message")).toHaveCount(63);
  await page.getByRole("button", { name: "New activity", exact: true }).click();
  await expect
    .poll(() =>
      feed.evaluate(
        (element) =>
          element.scrollHeight - element.scrollTop - element.clientHeight,
      ),
    )
    .toBeLessThan(3);
  await feed.focus();
  await expect(feed).toBeFocused();
  await page.keyboard.press("PageUp");
  await expect
    .poll(() =>
      feed.evaluate(
        (element) =>
          element.scrollHeight - element.scrollTop - element.clientHeight,
      ),
    )
    .toBeGreaterThan(100);
  expect(f.errors).toEqual([]);
});

test("switches threads without losing drafts and fills the viewport", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  f.item.state = "completed";
  f.item.latest_attempt_id = "attempt_existing";
  const second = { ...f.item, id: "work_two" };
  await page.route("**/ui-api/work-items?project_id=A", (route) =>
    route.fulfill({ json: { items: [f.item, second] } }),
  );
  await page.route("**/ui-api/work-items/work_two?project_id=A", (route) =>
    route.fulfill({ json: second }),
  );
  await page.route(
    "**/ui-api/work-items/*/instruction?project_id=A*",
    (route) => {
      const item = route.request().url().includes("work_two") ? second : f.item;
      return route.fulfill({
        json: {
          project_id: "A",
          work_item_id: item.id,
          instruction:
            (item.id === second.id ? "Fix login" : "Build gallery") +
            "\n" +
            "Request detail\n".repeat(100),
        },
      });
    },
  );
  await page.setViewportSize({ width: 1600, height: 1200 });
  await page.goto("/app/projects/A/work?work=work_one");
  const rail = page.locator("#thread-sidebar");
  const input = page.getByLabel("Message to your agent");
  await expect(
    rail.getByRole("button", { name: "Build gallery" }),
  ).toHaveAttribute("aria-pressed", "true");
  const badge = rail
    .getByRole("button", { name: "Build gallery" })
    .getByText("Draft", { exact: true });
  await input.fill("   ");
  await expect(badge).toHaveCount(0);
  await input.fill("Temporary draft");
  await expect(badge).toBeVisible();
  await input.clear();
  await expect(badge).toHaveCount(0);
  await input.fill("Gallery draft stays here");
  await rail.getByRole("button", { name: "Fix login" }).click();
  await expect(
    page.getByRole("heading", { name: "Fix login", exact: true }),
  ).toBeVisible();
  await expect(input).toHaveValue("");
  await input.fill("Login draft stays here");
  await rail.getByRole("button", { name: "Build gallery" }).click();
  await expect(input).toHaveValue("Gallery draft stays here");
  await expect(rail).toBeVisible();
  for (const viewport of [
    { width: 1600, height: 1200 },
    { width: 1280, height: 900 },
    { width: 1024, height: 900 },
    { width: 390, height: 844 },
    { width: 320, height: 568 },
  ]) {
    await page.setViewportSize(viewport);
    await expect
      .poll(async () => {
        const bounds = await page.locator(".visual-session").boundingBox();
        return Math.abs(viewport.height - bounds!.y - bounds!.height);
      })
      .toBeLessThanOrEqual(2);
    await expect(input).toBeInViewport();
    if (viewport.width < 1600)
      await expect(
        page.getByRole("button", { name: "Switch thread", exact: true }),
      ).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollHeight <= innerHeight &&
          document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    const feed = page.locator(".conversation-feed");
    await feed.evaluate(
      (element) => (element.scrollTop = element.scrollHeight),
    );
    await expect(input).toBeInViewport();
  }
  await page
    .getByRole("button", { name: "Switch thread", exact: true })
    .click();
  const drawer = page.getByRole("dialog", { name: "Threads", exact: true });
  await drawer.getByRole("textbox", { name: "Search threads" }).fill("login");
  await drawer.getByRole("button", { name: "Fix login" }).click();
  await expect(drawer).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Switch thread", exact: true }),
  ).toBeFocused();
  await expect(input).toHaveValue("Login draft stays here");
  expect(f.errors).toEqual([]);
});

test("new thread explains output-file limits before creation", async ({
  page,
}) => {
  const fixture = await conversationFixture(page);
  await page.goto("/app/projects/A/work");
  const start = page.getByRole("button", {
    name: "Create thread",
    exact: true,
  });
  await chooseWorker(page);
  await page
    .getByLabel("Model", { exact: true })
    .selectOption({ label: "worker-model · Codex" });
  await page.getByText("Keep specific output files", { exact: true }).click();
  const outputs = page.getByRole("textbox", {
    name: "Retained output paths",
    exact: true,
  });
  await outputs.fill(
    Array.from({ length: 33 }, (_, index) => `outputs/report-${index}.md`).join(
      "\n",
    ),
  );
  await expect(outputs).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("alert")).toContainText("at most 32");
  await expect(start).toBeDisabled();
  await outputs.fill("outputs/report.md");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByLabel("Work profile").selectOption("data-science");
  await page
    .getByLabel("Model", { exact: true })
    .selectOption({ label: "worker-model · Codex" });
  await expect(start).toBeEnabled();
  expect(fixture.posts).toEqual([]);
});

test("creates an empty thread after model selection and waits for the first message", async ({
  page,
}) => {
  const f = await conversationFixture(page);
  f.item.kind = "software";
  await page.goto("/app/projects/A/work");
  await expect(page.getByLabel("Message to your agent")).toHaveCount(0);
  await expect(page.getByLabel("Work profile").locator("option")).toHaveText([
    "Software",
    "Desktop App Development",
    "Research / Data Science",
  ]);
  await expect(
    page.getByRole("button", { name: "Create work item", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Model ID", { exact: true })).toHaveCount(0);
  const start = page.getByRole("button", {
    name: "Create thread",
    exact: true,
  });
  await expect(start).toBeEnabled();
  await chooseWorker(page);
  await page
    .getByLabel("Model", { exact: true })
    .selectOption({ label: "chosen-model · Claude" });
  await start.click();
  await expect(page).toHaveURL(/work=work_one/);
  expect(
    f.posts.find((p) => p.path === "/ui-api/work-items")?.body,
  ).toMatchObject({
    empty_thread: true,
    kind: "software",
    provider: "claude",
    model: "chosen-model",
  });
  expect(f.posts).toHaveLength(1);
  expect(f.posts[0].body).not.toHaveProperty("instruction");
  await page.reload();
  await page.getByLabel("Message to your agent").fill("Build a landing page.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Stop task", exact: true }),
  ).toBeVisible();
  expect(f.posts.find((p) => p.path.endsWith("/continue"))?.body).toMatchObject(
    {
      instruction: "Build a landing page.",
      expected_attempt_id: "",
    },
  );
});

test("retrying the worker list does not create a thread", async ({ page }) => {
  const fixture = await conversationFixture(page);
  let offline = true;
  await page.route("**/ui-api/workspaces?**", (route) =>
    offline
      ? route.fulfill({ status: 503, json: { code: "STORAGE_UNAVAILABLE" } })
      : route.fulfill({ json: { items: [] } }),
  );
  await page.goto("/app/projects/A/work");
  await expect(page.getByRole("alert")).toBeVisible();
  offline = false;
  await page
    .getByRole("alert")
    .getByRole("button", { name: "Try again", exact: true })
    .click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(fixture.posts).toEqual([]);
  const start = page.getByRole("button", {
    name: "Create thread",
    exact: true,
  });
  await expect(start).toBeEnabled();
  await expect(page.getByText(/Starts automatically/)).toBeVisible();
  await start.click();
  await expect(page).toHaveURL(/work=work_one/);
  const body = fixture.posts.find((p) => p.path === "/ui-api/work-items")?.body;
  expect(body).toMatchObject({ workspace_id: "", kind: "software" });
  expect(body).not.toHaveProperty("model");
});

test("Project Agent opens a new thread without starting an environment or choosing a ready worker", async ({
  page,
}) => {
  const f = await conversationFixture(page);
  await page.goto("/app/projects/A/workspaces");
  const agent = page.getByRole("region", { name: "Project Agent" });
  await expect(agent).toContainText("On demand");
  await agent.getByRole("link", { name: "New thread" }).click();
  await expect(page.getByLabel("Worker", { exact: true })).not.toBeVisible();
  expect(f.posts).toEqual([]);
  await page
    .getByRole("button", { name: "Create thread", exact: true })
    .click();
  await expect(page).toHaveURL(/work=work_one/);
  expect(f.posts).toHaveLength(1);
  expect(f.posts[0].body).toMatchObject({
    empty_thread: true,
    workspace_id: "",
  });
  expect(f.posts[0].body).not.toHaveProperty("model");
});

test("required model selection can wake the Project Agent from a new thread", async ({
  page,
}) => {
  const f = await conversationFixture(page);
  let ready = false;
  const agent = {
    id: "ws_one",
    project_id: "A",
    project_agent: true,
    name: "Project Agent",
  };
  await page.route("**/ui-api/projects/A/capabilities", (r) =>
    r.fulfill({ json: { requires_agent_selection: true } }),
  );
  await page.route("**/ui-api/workspaces?**", (r) =>
    r.fulfill({
      json: { items: ready ? [{ ...agent, ready: true, state: "READY" }] : [] },
    }),
  );
  await page.route("**/ui-api/workspaces", (r) => {
    expect(r.request().postDataJSON()).toEqual({
      project_id: "A",
      project_agent: true,
    });
    return r.fulfill({ json: { ...agent, ready: false, state: "STOPPED" } });
  });
  await page.route("**/ui-api/workspaces/ws_one/start", (r) => {
    ready = true;
    return r.fulfill({ json: { ...agent, ready: true, state: "READY" } });
  });
  await page.goto("/app/projects/A/work");
  const create = page.getByRole("button", {
    name: "Create thread",
    exact: true,
  });
  await expect(page.getByLabel("Model", { exact: true })).toHaveValue(
    JSON.stringify(["codex", "worker-model"]),
  );
  await expect(create).toBeEnabled();
  await create.click();
  await expect(page).toHaveURL(/work=work_one/);
  expect(f.posts[0].body).toMatchObject({
    model: "worker-model",
    provider: "codex",
    workspace_id: "",
  });
});

test("worker catalog supplies models and restores the worker default", async ({
  page,
}) => {
  const f = await conversationFixture(page);
  await page.goto("/app/projects/A/work");
  await chooseWorker(page);
  const model = page.getByLabel("Model", { exact: true });
  await expect(model).toBeEnabled();
  await expect(model.locator("option")).toHaveText([
    "worker-model (worker default)",
    "worker-model · Codex",
    "chosen-model · Claude",
  ]);
  await model.selectOption(JSON.stringify(["claude", "chosen-model"]));
  await model.selectOption({ label: "worker-model · Codex" });
  await page.getByLabel("Reasoning effort").selectOption("high");
  await page.getByLabel("Work profile").selectOption("software");
  await page
    .getByRole("button", { name: "Create thread", exact: true })
    .click();
  await expect(page).toHaveURL(/work=work_one/);
  expect(
    f.posts.find((p) => p.path === "/ui-api/work-items")?.body,
  ).toMatchObject({
    workspace_id: "ws_one",
    provider: "codex",
    model: "worker-model",
    reasoning_effort: "high",
  });
});

test("a follow-up switches model on the same thread and worker", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  await page.goto("/app/projects/A/work?work=work_one");
  await page.getByRole("button", { name: "Start task", exact: true }).click();
  f.finish();
  await expect(
    page.getByRole("button", { name: /^Choose model:/ }),
  ).toBeEnabled({ timeout: 10000 });
  await page.getByRole("button", { name: /^Choose model:/ }).click();
  const model = page.getByLabel("Model", { exact: true });
  await expect(model).toBeEnabled({ timeout: 10000 });
  await model.selectOption(JSON.stringify(["claude", "chosen-model"]));
  await page
    .getByLabel("Message to your agent", { exact: true })
    .fill("Continue from the report using this model.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect
    .poll(() => f.posts.filter((p) => p.path.endsWith("/continue")).length)
    .toBe(1);
  expect(f.posts.find((p) => p.path.endsWith("/continue"))?.body).toMatchObject(
    {
      project_id: "A",
      expected_attempt_id: "attempt_1",
      instruction: "Continue from the report using this model.",
      selection: { provider: "claude", model: "chosen-model" },
    },
  );
  expect(f.posts.filter((p) => p.path === "/ui-api/work-items")).toHaveLength(
    0,
  );
  await expect(page).toHaveURL(/work=work_one/);
  expect(f.errors).toEqual([]);
});

test("catalog failure offers a retry without creating a thread", async ({
  page,
}) => {
  const f = await conversationFixture(page);
  let unavailable = true;
  await page.route("**/ui-api/workspaces/ws_one/models", (route) =>
    route.fulfill(
      unavailable
        ? { status: 503, json: { code: "MODEL_CATALOG_UNAVAILABLE" } }
        : {
            json: {
              workspace_id: "ws_one",
              items: [{ provider: "codex", model: "fresh-model" }],
            },
          },
    ),
  );
  await page.goto("/app/projects/A/work");
  await chooseWorker(page);
  const retry = page.getByRole("button", { name: "Retry loading models" });
  await expect(retry).toBeVisible();
  const model = page.getByLabel("Model", { exact: true });
  await expect(model).toBeDisabled();
  unavailable = false;
  await retry.click();
  await expect(model).toBeEnabled();
  await expect(
    model.getByRole("option", { name: "fresh-model · Codex" }),
  ).toHaveCount(1);
  expect(f.posts).toEqual([]);
});

test("failed runs explain the difference between memory and time limits", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  await page.goto("/app/projects/A/work?work=work_one");
  await page.getByRole("button", { name: "Start task", exact: true }).click();
  f.item.state = "failed";
  f.attempts[0].state = "failed";
  f.attempts[0].error_code = "WORKER_OUT_OF_MEMORY";
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("single build job");
  f.attempts[0].error_code = "EXECUTION_TIMEOUT";
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("10-minute time limit");
});

test("retry is inside the task error and icon controls have accessible labels", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  await page.goto("/app/projects/A/work?work=work_one");
  await page.getByRole("button", { name: "Start task", exact: true }).click();
  f.item.state = "failed";
  f.attempts[0].state = "failed";
  f.attempts[0].error_code = "TASK_FAILED";
  await page.reload();
  const retry = page
    .getByRole("alert")
    .getByRole("button", { name: "Retry task", exact: true });
  await expect(retry).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry task", exact: true }),
  ).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toHaveText("");
  await expect(
    page.getByRole("button", { name: "Task settings", exact: true }),
  ).toHaveText("");
  await expect(retry).toHaveAttribute("data-variant", "outline");
  await expect(retry).toHaveCSS("border-top-width", "1px");
  for (const width of [1600, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    const collapse = page.getByRole("button", {
      name: "Collapse preview",
      exact: true,
    });
    if (await collapse.isVisible()) await collapse.click();
    if (width === 1600) {
      await expect(
        page.getByRole("textbox", { name: "Search threads", exact: true }),
      ).toBeInViewport();
    }
    const input = page.getByLabel("Message to your agent");
    for (const draft of [
      "",
      "First line\nSecond line\nThird line\nFourth line",
    ]) {
      await input.fill(draft);
      const field = (await input.boundingBox())!;
      const send = (await page
        .getByRole("button", { name: "Send", exact: true })
        .boundingBox())!;
      const box = (await page
        .locator(".conversation-compose-input")
        .boundingBox())!;
      if (width === 1600 || draft === "") {
        expect(send.x).toBeGreaterThanOrEqual(field.x + field.width);
      } else {
        expect(send.y).toBeGreaterThanOrEqual(field.y + field.height);
      }
      expect(send.x).toBeGreaterThanOrEqual(box.x);
      expect(send.x + send.width).toBeLessThanOrEqual(box.x + box.width);
      expect(send.y + send.height).toBeLessThanOrEqual(box.y + box.height);
    }
    await input.fill("");
  }
  await retry.click();
  await expect(
    page.getByRole("button", { name: "Stop task", exact: true }),
  ).toBeVisible();
});

test("Files keeps recorded changes and saved outputs when the worker is private", async ({
  page,
}) => {
  const f = await conversationFixture(page, "awaiting_review");
  Object.assign(f.item, {
    kind: "software",
    chat_access: "owner",
    file_space: "worker",
    can_browse_files: false,
  });
  let liveRequests = 0;
  await page.route(
    "**/ui-api/work-items/work_one/files?project_id=A",
    (route) => {
      liveRequests++;
      return route.fulfill({
        status: 404,
        json: { code: "NOT_FOUND_OR_FORBIDDEN" },
      });
    },
  );
  await page.route(
    "**/ui-api/work-items/work_one/attempts/*/changes?project_id=A",
    (route) =>
      route.fulfill({
        json: {
          files: [
            {
              path: "app.js",
              status: "A",
              source: Buffer.from("recorded source").toString("base64"),
            },
          ],
        },
      }),
  );
  await page.goto("/app/projects/A/work?work=work_one&view=files");
  const files = page.getByRole("region", { name: "Task files" });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(
      files.getByText("Live files are unavailable for this task."),
    ).toBeVisible();
    await expect(files.getByRole("alert")).toHaveCount(0);
    await files.getByRole("button", { name: "app.js, Added" }).click();
    await expect(
      files.getByRole("region", { name: "File contents" }),
    ).toContainText("recorded source");
    const saved = files.getByRole("region", { name: "Saved files" });
    const folder = saved.getByRole("button", { name: "outputs", exact: true });
    await expect(folder).toHaveAttribute("aria-expanded", "false");
    await folder.click();
    await saved.getByRole("button", { name: "outputs/report.md" }).click();
    await expect(
      files.getByRole("region", { name: "File contents" }),
    ).toContainText("All four tests passed.");
    await folder.click();
  }
  expect(liveRequests).toBe(0);
});

test("Files browses nested workspace folders and filters full paths", async ({
  page,
}, testInfo) => {
  const f = await conversationFixture(page, "awaiting_review");
  f.item.kind = "data-science";
  f.attempts[0].artifacts = [];
  const paths = [
    "outputs/visualizations/summary.json",
    "outputs/visualizations/goes19-glm-flashes-playback-v1.json",
    "scripts/__pycache__/inspect_s3.cpython-313.pyc",
    "scripts/inspect_s3.py",
    "scripts/summary.json",
    "README.md",
  ];
  await page.route(
    "**/ui-api/work-items/work_one/files?project_id=A",
    (route) => {
      if (route.request().method() === "GET")
        return route.fulfill({ json: { paths } });
      const { path } = route.request().postDataJSON();
      return route.fulfill({
        json: {
          path,
          content: Buffer.from(JSON.stringify({ source: path })).toString(
            "base64",
          ),
        },
      });
    },
  );
  await page.goto("/app/projects/A/work?work=work_one&view=files");
  const files = page.getByRole("region", { name: "Task files" });
  const workspace = files.getByRole("region", { name: "Workspace files" });
  const button = (name: string) =>
    workspace.getByRole("button", { name, exact: true });
  const first = button(paths[0]);
  const scripts = button("scripts");
  const contents = files.getByRole("region", { name: "File contents" });
  const filter = files.getByRole("searchbox", { name: "Filter files" });
  await expect(first).toHaveText("summary.json");
  await expect(first).toHaveAttribute("title", paths[0]);
  await expect(first).toHaveAttribute("aria-current", "true");
  await expect(contents).toContainText(paths[0]);
  await expect(scripts).toHaveAttribute("aria-expanded", "false");
  await scripts.press("ArrowRight");
  await scripts.press("ArrowRight");
  await expect(button("__pycache__")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(scripts).toBeFocused();
  await button(paths[4]).click();
  await expect(contents).toContainText(paths[4]);
  await expect(button(paths[4])).toHaveText("summary.json");
  await expect(button(paths[4])).toHaveAttribute("aria-current", "true");
  await expect(first).not.toHaveAttribute("aria-current", "true");
  await page.screenshot({ path: testInfo.outputPath("files-desktop.png") });
  await scripts.click();
  await expect(button(paths[4])).toHaveCount(0);
  await expect(contents).toContainText(paths[4]);
  await filter.fill("__PYCACHE__/inspect");
  await expect(button(paths[2])).toBeVisible();
  await expect(button(paths[3])).toHaveCount(0);
  await expect(button("outputs")).toHaveCount(0);
  await filter.fill("missing.file");
  await expect(files.getByText("No files match this filter.")).toBeVisible();
  const clear = files.getByRole("button", { name: "Clear filter" });
  await clear.press("Enter");
  await expect(filter).toBeFocused();
  await expect(contents).toContainText(paths[4]);
  await expect(button("__pycache__")).toHaveAttribute("aria-expanded", "false");
  await page.setViewportSize({ width: 390, height: 844 });
  await button("outputs").click();
  await button(paths[3]).click();
  await expect(contents).toContainText(paths[3]);
  await expect(
    files.getByRole("link", { name: "Download", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath("files-phone.png") });
  expect(f.errors).toEqual([]);
});

test("Files shows one retry when both lists fail", async ({ page }) => {
  await conversationFixture(page, "awaiting_review");
  let unavailable = true;
  for (const [path, response] of [
    ["files", { paths: ["README.md"] }],
    ["attempts/*/changes", { files: [{ path: "app.js", status: "M" }] }],
  ] as const) {
    await page.route(
      `**/ui-api/work-items/work_one/${path}?project_id=A`,
      (route) =>
        unavailable
          ? route.fulfill({
              status: 404,
              json: { code: "NOT_FOUND_OR_FORBIDDEN" },
            })
          : route.fulfill({ json: response }),
    );
  }
  await page.goto("/app/projects/A/work?work=work_one&view=files");
  const explorer = page.getByRole("complementary", { name: "File explorer" });
  await expect(explorer.getByRole("alert")).toHaveText(
    /Could not load changed files or workspace files/,
  );
  await expect(explorer.getByRole("button", { name: "Try again" })).toHaveCount(
    1,
  );
  unavailable = false;
  await explorer.getByRole("button", { name: "Try again" }).click();
  await expect(
    explorer.getByRole("button", { name: "README.md" }),
  ).toBeVisible();
  await expect(explorer.getByRole("button", { name: /app.js/ })).toBeVisible();
  await expect(explorer.getByRole("alert")).toHaveCount(0);
});

test("Files keeps workspace contents and the last diff after a no-op follow-up", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  const first = f.addRun();
  f.finish();
  f.attempts[0].artifacts = [];
  await page.route(
    "**/ui-api/work-items/work_one/files?project_id=A",
    (route) =>
      route.fulfill({
        json:
          route.request().method() === "GET"
            ? { paths: ["app/index.html", "README.md"] }
            : {
                path: "app/index.html",
                content: Buffer.from("<h1>Live application</h1>\n").toString(
                  "base64",
                ),
              },
      }),
  );
  await page.route(
    "**/ui-api/work-items/work_one/attempts/*/changes?project_id=A",
    (route) =>
      route.fulfill({
        json: route.request().url().includes(first.id)
          ? {
              files: [{ path: "app/index.html", status: "A" }],
              diff: "diff --git a/app/index.html b/app/index.html\n@@ -0,0 +1 @@\n+<h1>Recorded application</h1>\n",
            }
          : { files: [] },
      }),
  );
  await page.goto("/app/projects/A/work?work=work_one&view=files");
  const files = page.getByRole("region", { name: "Task files" });
  const workspace = files.getByRole("region", { name: "Workspace files" });
  await expect(
    files.getByRole("button", { name: "app/index.html, Added" }),
  ).toBeVisible();
  await workspace.getByRole("button", { name: "app", exact: true }).click();
  await workspace.getByRole("button", { name: "app/index.html" }).click();
  await expect(
    files.getByRole("region", { name: "File contents" }),
  ).toContainText("Live application");
  await files.getByRole("button", { name: "Diff", exact: true }).click();
  await expect(files.getByLabel("Git diff")).toContainText(
    "Recorded application",
  );
  const second = f.addRun(first.id);
  f.finish();
  f.attempts[1].artifacts = [];
  const run = page.getByRole("combobox", { name: "File changes by run" });
  await expect(run).toHaveValue("");
  await expect(files.getByText("Changes from run 1.")).toBeVisible();
  await expect(
    workspace.getByRole("button", { name: "README.md" }),
  ).toBeVisible();
  await expect(files.getByLabel("Git diff")).toContainText(
    "Recorded application",
  );
  await run.selectOption(second.id);
  await expect(
    files.getByText("No project files changed in this run."),
  ).toBeVisible();
  await expect(
    workspace.getByRole("button", { name: "app/index.html" }),
  ).toHaveAttribute("aria-current", "true");
  await expect(
    files.getByRole("region", { name: "File contents" }),
  ).toContainText("Live application");
  await run.selectOption("");
  const changed = files.getByRole("region", { name: "Changed files" });
  await changed.getByRole("button", { name: "app", exact: true }).click();
  await expect(
    changed.getByRole("button", { name: "app/index.html, Added" }),
  ).toBeVisible();
  expect(new URL(page.url()).searchParams.has("attempt")).toBe(false);
  await page.reload();
  await expect(run).toHaveValue("");
  await expect(files.getByText("Changes from run 1.")).toBeVisible();
});

test("Files reviews diffs and sends line-specific feedback from the workspace", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  f.state.reply = "Saved [measurements](outputs/measurements.csv).";
  await page.route(
    "**/ui-api/work-items/work_one/attempts/attempt_1/changes?project_id=A",
    (route) =>
      route.fulfill({
        json: {
          files: [
            { path: "outputs/measurements.csv", status: "A" },
            {
              path: "src/score model.ts",
              status: "M",
              source: Buffer.from(
                "// The complete file starts here.\n" +
                  "\n".repeat(6) +
                  "const score = 72;\nconst scale = 100;\n",
              ).toString("base64"),
            },
          ],
          diff: [
            "diff --git a/outputs/measurements.csv b/outputs/measurements.csv",
            "@@ -0,0 +1 @@",
            "+experiment,score",
            "diff --git a/src/score model.ts b/src/score model.ts",
            "@@ -8 +8,2 @@",
            "-const score = 0;",
            "+const score = 72;",
            "+const scale = 100;",
            "@@ -30 +31 @@",
            "-total = count;",
            "+total = score * count;",
            "",
          ].join("\n"),
        },
      }),
  );
  await page.route("**/ui-api/work-items/work_one/data", (route) =>
    route.fulfill({
      json: {
        path: "outputs/measurements.csv",
        content: Buffer.from(
          "experiment,score\nbaseline,72\nrevision,86",
        ).toString("base64"),
      },
    }),
  );
  await page.goto("/app/projects/A/work?work=work_one");
  await page.getByRole("button", { name: "Start task", exact: true }).click();
  f.finish();
  f.attempts[0].artifacts = [];
  await page.reload();
  await expect(page.getByText("measurements", { exact: true })).toBeVisible();
  await conversationTool(page, "Files");
  const files = page.getByRole("region", { name: "Task files" });
  const changed = files.getByRole("region", { name: "Changed files" });
  const diff = files.getByLabel("Git diff");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    changed.getByRole("button", { name: "outputs/measurements.csv, Added" }),
  ).toHaveAttribute("aria-current", "true");
  const source = files.getByRole("region", { name: "File contents" });
  await expect(source).toContainText("baseline,72");
  await expect(diff).toHaveCount(0);
  await expect(
    files.getByRole("link", { name: "Download", exact: true }),
  ).toBeVisible();
  await files.getByRole("button", { name: "Diff", exact: true }).click();
  await expect(diff).toContainText("experiment,score");
  await expect(diff).not.toContainText("const score = 72;");

  await files
    .getByRole("searchbox", { name: "Filter files" })
    .fill("score model");
  await expect(
    changed.getByRole("button", { name: "src/score model.ts, Modified" }),
  ).toBeVisible();
  await expect(source).toContainText("// The complete file starts here.");
  await expect(source).toContainText("const score = 72;");
  await expect(source.locator("diffs-container [data-line='8']")).toContainText(
    "const score = 72;",
  );
  await expect(
    source.locator("diffs-container [data-line='8'] span[style]").first(),
  ).toBeVisible();
  await expect(diff).toHaveCount(0);
  const lineNumber = (n: number) =>
    source.locator(`[data-column-number="${n}"]`);
  await lineNumber(7).dragTo(lineNumber(9));
  await expect(files.getByText("L7–9", { exact: true })).toBeVisible();
  await lineNumber(8).click({ modifiers: ["Shift"] });
  await expect(files.getByText("L7–8", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    files.getByRole("button", { name: "Clear selection" }),
  ).toHaveCount(0);
  await files.getByRole("button", { name: "Diff", exact: true }).click();
  await expect(diff).toContainText("const score = 72;");
  await expect(diff).not.toContainText("experiment,score");
  await expect(diff).not.toContainText("// The complete file starts here.");
  await files.getByRole("button", { name: "Next hunk" }).click();
  await files.getByRole("button", { name: "Next hunk" }).click();
  await expect(files.getByText("2 / 2", { exact: true })).toBeVisible();
  await files.getByRole("button", { name: "Select lines" }).click();
  await expect(files.getByRole("spinbutton")).toHaveCount(0);
  await expect(diff).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(files.getByText("After L8–9")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    files.getByRole("button", { name: "Clear selection" }),
  ).toHaveCount(0);
  const addedLine = (n: number) =>
    diff.locator(
      `[data-column-number="${n}"][data-line-type="change-addition"]`,
    );
  await addedLine(9).dragTo(addedLine(8));
  await expect(files.getByText("After L8–9")).toBeVisible();
  await expect(
    diff.locator("[data-column-number][data-selected-line]"),
  ).toHaveCount(2);
  await files.getByRole("button", { name: "Explain selected lines" }).click();
  const draft = page.getByLabel("Message to your agent");
  const suggestion = 'Explain "src/score model.ts:8-9" (revision attempt_1): ';
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue(suggestion);
  expect(
    f.posts.filter((post) => post.path.endsWith("/continue")),
  ).toHaveLength(0);
  await draft.fill(suggestion + "Use the configured threshold.");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(files).toBeInViewport();
  await expect(draft).toBeInViewport();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(
    page
      .getByRole("region", { name: "Agent output" })
      .getByRole("region", { name: "measurements" })
      .getByRole("img", { name: "score by experiment", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect
    .poll(() => f.posts.find((post) => post.path.endsWith("/continue"))?.body)
    .toMatchObject({
      expected_attempt_id: "attempt_1",
      instruction: suggestion + "Use the configured threshold.",
    });
  await page
    .getByRole("button", { name: "Task settings", exact: true })
    .click();
  await page
    .getByRole("link", { name: "Worker: Research worker", exact: true })
    .click();
  await expect(page).toHaveURL(/workspaces\/ws_one$/);
  await expect(
    page.getByRole("heading", { name: "Research worker", exact: true }),
  ).toBeVisible();
});

test("expired previews can restart their saved application directly", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  f.apps.push({
    id: "previous",
    state: "expired",
    ready: false,
    application: { directory: "site", command: "npm run dev", port: 3000 },
  });
  await page.goto("/app/projects/A/work?work=work_one");
  await conversationTool(page, "Preview");
  await page
    .getByRole("button", { name: "Restart preview", exact: true })
    .click();
  expect(
    f.posts.find((p) => p.path.endsWith("/applications"))?.body.application,
  ).toEqual({ directory: "site", command: "npm run dev", port: 3000 });
});

test("thread direction stays clear while settings and model controls preserve the draft", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/app/projects/A/work?work=work_one");
  const heading = page.locator(".conversation-thread-heading");
  await expect(heading).not.toContainText("Owner:");
  await expect(heading).not.toContainText("Worker:");
  await expect(page.getByLabel("Model", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Start task", exact: true }).click();
  const stop = page.getByRole("button", { name: "Stop task", exact: true });
  await expect(stop).toHaveText("Stop");
  const composer = page.getByLabel("Message to your agent", { exact: true });
  await composer.fill("Keep this direction while I inspect settings.");
  await page
    .getByRole("button", { name: "Task settings", exact: true })
    .click();
  const settings = page.getByRole("dialog", {
    name: "Task settings",
    exact: true,
  });
  await expect(
    settings.getByLabel("Agent controller", { exact: true }),
  ).toBeDisabled();
  await expect(
    settings.getByText(
      "Stop the current run before changing control or the reviewer.",
    ),
  ).toBeVisible();
  await expect(settings.getByText("work_one", { exact: true })).toBeHidden();
  await settings
    .getByText("Task and run details", { exact: true })
    .press("Enter");
  await expect(settings.getByText("work_one", { exact: true })).toBeVisible();
  await checkRegion(page, ".thread-settings-sheet");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Task settings", exact: true }),
  ).toBeFocused();
  await expect(composer).toHaveValue(
    "Keep this direction while I inspect settings.",
  );
  await page.getByRole("button", { name: "Workspace", exact: true }).click();
  await expect(composer).toHaveValue(
    "Keep this direction while I inspect settings.",
  );
  const titleBox = (await heading.locator("h2").boundingBox())!;
  const actionsBox = (await heading
    .getByRole("button", { name: "Task settings", exact: true })
    .boundingBox())!;
  expect(
    titleBox.x + titleBox.width <= actionsBox.x ||
      titleBox.y + titleBox.height <= actionsBox.y,
  ).toBe(true);
  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await checkRegion(page, ".conversation-session");
  await stop.click();
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toBeVisible();
  await expect(composer).toHaveValue(
    "Keep this direction while I inspect settings.",
  );
  await page.getByRole("button", { name: /^Choose model:/ }).click();
  await expect(page.getByLabel("Model", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(composer).toHaveValue(
    "Keep this direction while I inspect settings.",
  );
  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    const send = await page
      .getByRole("button", { name: "Send", exact: true })
      .boundingBox();
    expect(send).not.toBeNull();
    expect(send!.x).toBeGreaterThanOrEqual(0);
    expect(send!.x + send!.width).toBeLessThanOrEqual(width);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  expect(f.posts.filter((p) => p.path.endsWith("/cancel"))).toHaveLength(1);
});

test("workspace marks new replies on the Conversation button without interrupting the draft", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/app/projects/A/work?work=work_one");
  await page.getByRole("button", { name: "Start task", exact: true }).click();
  await expect(page.getByText("1 tool action", { exact: true })).toBeVisible();
  const composer = page.getByLabel("Message to your agent", { exact: true });
  await composer.fill("Make the welcome page easier to scan.");
  await page.getByRole("button", { name: "Workspace", exact: true }).click();
  const workspace = page.getByRole("region", {
    name: "Task workspace",
    exact: true,
  });
  await expect(workspace).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Conversation and agent activity" }),
  ).toBeHidden();
  await expect(composer).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Stop task", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Open preview", exact: true }),
  ).toHaveCount(0);
  const threadView = page.getByRole("group", { name: "Thread view" });
  const unread = threadView.getByRole("status");
  await expect(unread).toBeEmpty();
  await composer.focus();
  f.finish();
  await expect(unread).toHaveText("New agent message", { timeout: 10000 });
  await expect(
    page.getByRole("button", { name: "View message", exact: true }),
  ).toHaveCount(0);
  await expect(
    workspace.getByRole("tab", { name: "Output", exact: true }),
  ).toHaveCount(0);
  await expect(workspace.getByText(f.state.reply, { exact: true })).toHaveCount(
    0,
  );
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("Make the welcome page easier to scan.");
  await expect(workspace).toBeVisible();
  expect(f.posts.filter((p) => p.path.endsWith("/continue"))).toHaveLength(0);
  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(composer).toBeVisible();
    const composeBox = (await page
      .locator(".conversation-composer")
      .boundingBox())!;
    const outputBox = (await workspace.boundingBox())!;
    expect(outputBox.y + outputBox.height).toBeLessThanOrEqual(composeBox.y);
    expect(composeBox.y + composeBox.height).toBeLessThanOrEqual(901);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toBeEnabled();
  await checkRegion(page, ".conversation-session");
  await selectThreadView(page, "Conversation");
  await expect(page.getByText(f.state.reply, { exact: true })).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Conversation and agent activity" }),
  ).toBeFocused();
  await expect(unread).toBeEmpty();
  await expect(composer).toHaveValue("Make the welcome page easier to scan.");
  await selectThreadView(page, "Workspace");
  await expect(unread).toBeEmpty();
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Stop task", exact: true }),
  ).toBeVisible();
  await expect(workspace).toBeVisible();
  expect(f.posts.filter((p) => p.path.endsWith("/continue"))).toHaveLength(1);
  await page.getByRole("button", { name: "Stop task", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Retry task", exact: true }),
  ).toBeVisible();
  await expect(workspace).toBeVisible();
  await page.reload();
  await expect(workspace).toBeVisible();
  await expect(unread).toBeEmpty();
  expect(f.errors).toEqual([]);
});

test("Workspace and Conversation keep the same layout across viewports", async ({
  page,
  context,
}) => {
  const f = await conversationFixture(page, "awaiting_review");
  f.state.alternateWorker = true;
  f.item.kind = "software";
  f.apps.push({
    id: "service_live",
    state: "active",
    ready: true,
    application: { port: 4173 },
  });
  await context.route(
    "http://preview-0123456789abcdef0123456789abcdef.localhost:4173/**",
    (route) =>
      route.fulfill({ contentType: "text/html", body: "Live preview" }),
  );

  const laptop = { width: 1366, height: 650 };
  await page.setViewportSize(laptop);
  await page.goto("/app/projects/A/work?work=work_one");
  const rail = page.locator("#thread-sidebar");
  await expect(rail).toBeHidden();
  await conversationTool(page, "Preview");

  const preview = page.locator('iframe[title="Application preview"]');
  await expect(preview.contentFrame().locator("body")).toHaveText(
    "Live preview",
  );
  const sharedLayout = () =>
    Promise.all(
      [
        ".conversation-thread-heading",
        ".thread-settings-trigger",
        ".thread-footer",
        ".conversation-composer",
        "#work-followup",
      ].map((selector) => page.locator(selector).boundingBox()),
    );
  const conversation = page.getByRole("button", {
    name: "Conversation",
    exact: true,
  });
  for (const viewport of [
    laptop,
    { width: 1600, height: 1000 },
    { width: 320, height: 568 },
  ]) {
    await page.setViewportSize(viewport);
    const docked = viewport.width === 1600;
    await expect(rail).toBeVisible({ visible: docked });
    if (!docked && viewport.width >= laptop.width) {
      const bounds = (await preview.boundingBox())!;
      expect(bounds.width).toBeGreaterThan(viewport.width * 0.9);
      expect(bounds.height).toBeGreaterThan(viewport.height * 0.6);
    }
    const workspaceLayout = await sharedLayout();
    const switcher = page.getByRole("group", { name: "Thread view" });
    const phone = viewport.width < 640;
    const picker = switcher.getByRole("button", { name: /^Thread view:/ });
    await expect
      .poll(() => switcher.evaluate((el) => el.scrollWidth - el.clientWidth), {
        message: `View switcher fits at ${viewport.width}px`,
      })
      .toBeLessThanOrEqual(0);
    if (phone) {
      await expect(picker).toHaveText("Workspace");
      await picker.press("Enter");
      const menu = page.getByRole("menu");
      await expect(menu.getByRole("menuitemradio")).toHaveText([
        "Conversation",
        "Workspace",
        "Review",
      ]);
      await expect(
        menu.getByRole("menuitemradio", { name: "Workspace" }),
      ).toBeChecked();
      await page.keyboard.press("Escape");
      await expect(picker).toBeFocused();
    }
    await selectThreadView(page, "Review");
    if (phone) await expect(picker).toHaveText("Review");
    else
      await expect(
        switcher.getByRole("button", { name: "Review", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
    await selectThreadView(page, "Workspace");
    if (phone) {
      const row = page.locator(".thread-mobile-navigation");
      await expect(
        row.getByRole("group", { name: "Thread view" }),
      ).toBeVisible();
      const tools = row.getByRole("group", { name: "Workspace tools" });
      await expect(
        tools.getByRole("button", { name: "Preview", exact: true }),
      ).toBeVisible();
      await expect(
        tools.getByRole("button", { name: "Files", exact: true }),
      ).toBeVisible();
    }
    await expect(
      page
        .locator(".conversation-thread-heading")
        .getByRole("button", { name: "Task settings", exact: true }),
    ).toBeVisible();
    await expect(
      page
        .locator(".conversation-thread-heading")
        .getByRole("group", { name: "Thread view" }),
    ).toBeVisible();
    await selectThreadView(page, "Conversation");
    if (phone) await expect(picker).toHaveText("Conversation");
    else await expect(conversation).toHaveAttribute("aria-pressed", "true");
    await expect(rail).toBeVisible({ visible: docked });
    await expect(
      page.getByRole("group", { name: "Workspace tools" }),
    ).toHaveCount(0);
    expect(await sharedLayout()).toEqual(workspaceLayout);
    await conversationTool(page, "Preview");
  }
  await page.setViewportSize(laptop);

  const composer = page.getByLabel("Message to your agent", { exact: true });
  const worker = page.getByLabel("Worker for next message");
  await expect(composer).toBeInViewport();
  await expect(worker).toHaveCount(0);
  await page.getByRole("button", { name: "Task settings" }).click();
  await expect(
    page
      .getByRole("dialog", { name: "Task settings" })
      .getByLabel("Worker for next message"),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await composer.fill("Keep this draft while looking up another thread.");
  const switchThread = page.getByRole("button", { name: "Switch thread" });
  await switchThread.click();
  await expect(page.getByRole("dialog", { name: "Threads" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(switchThread).toBeFocused();
  await expect(composer).toHaveValue(
    "Keep this draft while looking up another thread.",
  );

  await conversation.click();
  await expect(rail).toBeHidden();
  await expect(switchThread).toBeVisible();
});

test("a historical thread uses the current Project Agent without pinning its next message to a worker", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  Object.assign(f.item, {
    automatic_worker: true,
    latest_attempt_id: "attempt_1",
    provider: "codex",
    model: "worker-model",
  });
  f.attempts.push({
    id: "attempt_1",
    task_id: "task_1",
    workspace_id: "ws_one",
    work_item_id: f.item.id,
    created_at: f.item.created_at,
  });
  f.finish();
  const catalogs: string[] = [];
  await page.route("**/ui-api/workspaces?**", (r) =>
    r.fulfill({
      json: {
        items: [
          {
            id: "ws_new",
            project_id: "A",
            project_agent: true,
            ready: true,
            state: "READY",
            name: "Project Agent",
          },
        ],
      },
    }),
  );
  await page.route("**/ui-api/workspaces/*/models", (r) => {
    const id = r.request().url().split("/").at(-2)!;
    catalogs.push(id);
    return r.fulfill({
      json: {
        workspace_id: id,
        items: [{ provider: "codex", model: "worker-model" }],
      },
    });
  });
  await page.goto("/app/projects/A/work?work=work_one");
  await expect(
    page.getByText("All four tests passed. The report is ready."),
  ).toBeVisible();
  await expect.poll(() => catalogs).toContain("ws_new");
  expect(catalogs).not.toContain("ws_one");
  await page.getByLabel("Message to your agent").fill("Continue the task");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect
    .poll(() => f.posts.some((p) => p.path.endsWith("/continue")))
    .toBe(true);
  const body = f.posts.find((p) => p.path.endsWith("/continue"))!.body;
  expect(body.expected_attempt_id).toBe("attempt_1");
  expect(body.workspace_id).toBeUndefined();
});

test("reads a stopped worker's cached conversation and sends the next message to another worker", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  f.state.alternateWorker = true;
  f.item.latest_attempt_id = "attempt_1";
  f.attempts.push({
    id: "attempt_1",
    task_id: "task_1",
    workspace_id: "ws_one",
    work_item_id: f.item.id,
    created_at: f.item.created_at,
  });
  f.finish();
  await page.goto("/app/projects/A/work?work=work_one");
  await expect(
    page.getByText("All four tests passed. The report is ready."),
  ).toBeVisible();
  await expect(page.getByText(/Cached history as of/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start worker to load history" }),
  ).toHaveCount(0);
  expect(f.posts).toHaveLength(0);
  await page.getByRole("button", { name: "Task settings" }).click();
  const settings = page.getByRole("dialog", { name: "Task settings" });
  await settings.getByLabel("Worker for next message").selectOption("ws_two");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await page
    .getByLabel("Message to your agent")
    .fill("Continue on the backup worker.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect
    .poll(
      () =>
        f.posts.find((post) => post.path.endsWith("/continue"))?.body
          .workspace_id,
    )
    .toBe("ws_two");
  expect(f.posts.some((post) => post.path.endsWith("/start"))).toBe(false);
});

test("opens Datasets from project navigation with no configured workers", async ({
  page,
}) => {
  await conversationFixture(page);
  await page.route("**/ui-api/workspaces?**", (route) =>
    route.fulfill({ json: { items: [] } }),
  );
  await page.route("**/projects/A/analysis/datasets?**", (route) =>
    route.fulfill({ json: { items: [] } }),
  );
  await page.route("**/projects/A/analysis/sources?**", (route) =>
    route.fulfill({ json: { items: [] } }),
  );
  await page.goto("/app/projects/A/work");
  await page.getByRole("link", { name: "Datasets", exact: true }).click();
  await expect(page).toHaveURL(/projects\/A\/datasets$/);
  await expect(
    page.getByText("No datasets in this project yet."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add data" }).press("Enter");
  await expect(
    page.getByRole("button", { name: /File upload/ }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("button", { name: "Browse files" }),
  ).toBeEnabled();
  await expect(page.getByRole("button", { name: /PostgreSQL/ })).toBeVisible();
  const picker = page.getByLabel("CSV or Parquet file");
  await picker.setInputFiles({
    name: "empty.csv",
    mimeType: "text/csv",
    buffer: Buffer.alloc(0),
  });
  await expect(page.getByRole("alert")).toContainText("empty");
  const drop = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File(["x,y\n1,2"], "example.csv", { type: "text/csv" }),
    );
    return transfer;
  });
  await page
    .getByText("Drop a file here")
    .dispatchEvent("drop", { dataTransfer: drop });
  await expect(page.getByText("example.csv")).toBeVisible();
  await page
    .getByRole("button", { name: "Remove selected file" })
    .press("Enter");
  await expect(
    page.getByRole("button", { name: "Browse files" }),
  ).toBeVisible();
});

test("uploads project datasets and sends only paginated preview requests", async ({
  page,
}) => {
  await conversationFixture(page);
  const dataset = {
    dataset_id: "dataset_sensor",
    name: "sensor.csv",
    format: "csv",
    size_bytes: 20,
    sha256: "c".repeat(64),
  };
  let uploaded = false;
  const previews: Record<string, unknown>[] = [];
  await page.route("**/projects/A/analysis/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    expect(url.searchParams.get("project_id")).toBe("A");
    if (url.pathname.endsWith("/sources"))
      return route.fulfill({ json: { items: [] } });
    if (url.pathname.endsWith("/upload")) {
      expect(url.searchParams.get("name")).toBe("sensor.csv");
      expect(req.headers()["content-type"]).toBe("application/octet-stream");
      expect(req.postData()).toBe("x,y\n2,3\n1,4");
      uploaded = true;
      return route.fulfill({ status: 201, json: dataset });
    }
    const columns = [
      { name: "x", type: "BIGINT" },
      { name: "y", type: "BIGINT" },
    ];
    if (url.pathname.endsWith("/schema"))
      return route.fulfill({ json: { ...dataset, columns } });
    if (url.pathname.endsWith("/preview")) {
      const query = req.postDataJSON();
      previews.push(query);
      const more = !query.cursor && !query.filters;
      const rows =
        query.filters?.[0]?.op === "is_null"
          ? []
          : query.cursor
            ? [[1, 4]]
            : [[2, 3]];
      return route.fulfill({
        json: {
          columns,
          rows,
          has_more: more,
          next_cursor: more ? "cursor-2" : null,
          truncated: false,
          sampled: false,
        },
      });
    }
    return route.fulfill({ json: { items: uploaded ? [dataset] : [] } });
  });
  await page.goto("/app/projects/A/workspaces/ws_one?panel=datasets");
  await expect(page).toHaveURL(/projects\/A\/datasets$/);
  await expect(
    page.getByText("No datasets in this project yet."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Add data" }).press("Enter");
  await page.getByLabel("CSV or Parquet file").setInputFiles({
    name: "sensor.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("x,y\n2,3\n1,4"),
  });
  await page.getByRole("button", { name: "Upload dataset" }).click();
  await expect(page.getByRole("table")).toContainText("BIGINT");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Page 2" }),
  ).toBeVisible();
  await expect(page.getByRole("table")).toContainText("4");
  await page.getByRole("button", { name: "x", exact: true }).click();
  await expect(page.getByRole("columnheader", { name: /^x/ })).toHaveAttribute(
    "aria-sort",
    "ascending",
  );
  await page.getByLabel("Filter column").selectOption("x");
  await page.getByLabel("Value", { exact: true }).fill("2");
  await page.getByRole("button", { name: "Apply filter" }).click();
  await expect
    .poll(() => previews.at(-1))
    .toEqual({
      limit: 100,
      sort: [{ field: "x", direction: "asc" }],
      filters: [{ field: "x", op: "contains", value: "2" }],
    });
  await expect(
    page.getByRole("status").filter({ hasText: "Page 1" }),
  ).toBeVisible();

  const previewCount = previews.length;
  await page.getByRole("button", { name: "Columns", exact: true }).click();
  const columnY = page.getByRole("menuitemcheckbox", {
    name: "y",
    exact: true,
  });
  await columnY.click();
  await expect(columnY).toHaveAttribute("aria-checked", "false");
  await expect(
    page.getByRole("menuitemcheckbox", { name: "x", exact: true }),
  ).toBeDisabled();
  await expect(page.getByRole("columnheader", { name: /^y/ })).toHaveCount(0);
  await columnY.press("Escape");
  expect(previews).toHaveLength(previewCount);

  await page.getByLabel("Match", { exact: true }).selectOption("is_null");
  await expect(page.getByLabel("Value", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Apply filter" }).click();
  await expect(
    page.getByRole("cell", { name: "No matching rows." }),
  ).toBeVisible();
  expect(previews.at(-1)?.filters).toEqual([{ field: "x", op: "is_null" }]);
  await page.getByRole("button", { name: "Clear filter" }).click();
  await page.getByLabel("Rows per page").selectOption("25");
  await expect
    .poll(() => previews.at(-1))
    .toEqual({ limit: 25, sort: [{ field: "x", direction: "asc" }] });
});

test("renders the same worker chart in a reply and a report, then handles missing worker data", async ({
  page,
}) => {
  const f = await conversationFixture(page, "awaiting_review");
  const fence = "```harbormaster-visualization\nchart_anomaly\n```";
  f.state.reply = "The tail contains anomalous readings.\n\n" + fence;
  f.state.report =
    "# Sensor investigation\n\n```harbormaster-visualization\nws_one/chart_anomaly\n```";
  let workerExists = true;
  await page.route(
    "**/workspaces/ws_one/analysis/artifacts/chart_anomaly**",
    async (route) => {
      const url = new URL(route.request().url());
      expect(url.searchParams.get("project_id")).toBe("A");
      if (!workerExists)
        return route.fulfill({
          status: 404,
          json: { code: "NOT_FOUND_OR_FORBIDDEN" },
        });
      if (url.pathname.endsWith("/data")) {
        expect(route.request().postDataJSON()).toEqual({});
        return route.fulfill({
          json: {
            columns: [
              { name: "bin", type: "BIGINT" },
              { name: "count", type: "BIGINT" },
            ],
            rows: [
              [0, 108],
              [10, 2],
            ],
            next_cursor: null,
            has_more: false,
            truncated: false,
            sampled: false,
          },
        });
      }
      return route.fulfill({
        json: {
          schema_version: "1.0",
          artifact_id: "chart_anomaly",
          type: "chart",
          title: "Sensor anomaly histogram",
          data: { source_type: "query_result", reference: "result_bins" },
          visualization: {
            chart_type: "histogram",
            encoding: {
              x: { field: "bin", type: "quantitative" },
              y: { field: "count", type: "quantitative" },
            },
          },
        },
      });
    },
  );
  await page.goto("/app/projects/A/work?work=work_one");
  const chart = page.getByRole("region", { name: "Sensor anomaly histogram" });
  await expect(chart.locator("svg:not([aria-hidden='true'])")).toBeVisible();
  await conversationTool(page, "Files");
  const files = page.getByRole("region", { name: "Task files" });
  await files
    .getByRole("button", { name: "outputs/report.md", exact: true })
    .click();
  await files.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(
    files
      .getByRole("region", { name: "Sensor anomaly histogram" })
      .locator("svg:not([aria-hidden='true'])"),
  ).toBeVisible();
  workerExists = false;
  await page.reload();
  await conversationTool(page, "Files");
  await files
    .getByRole("button", { name: "outputs/report.md", exact: true })
    .click();
  await files.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(
    files.getByRole("heading", { name: "Sensor investigation" }),
  ).toBeVisible();
  await expect(files.getByText(/^Worker data is unavailable/)).toBeVisible();
  expect(f.errors).toEqual([]);
});

for (const compatibility of [false, true]) {
  test(`draws geographic and Cartesian point artifacts${compatibility ? " with compatibility heatmaps" : ""}`, async ({
    playwright,
    baseURL,
  }) => {
    const browser = await playwright.chromium.launch({
      args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
    });
    try {
      const page = await browser.newPage({ baseURL });
      if (compatibility) {
        await page.addInitScript(() => {
          const getExtension: (name: string) => unknown =
            WebGL2RenderingContext.prototype.getExtension;
          Object.defineProperty(
            WebGL2RenderingContext.prototype,
            "getExtension",
            {
              value(this: WebGL2RenderingContext, name: string) {
                return name === "EXT_float_blend"
                  ? null
                  : getExtension.call(this, name);
              },
            },
          );
        });
      }
      const f = await conversationFixture(page, "awaiting_review");
      f.state.reply =
        "Coordinate checks\n\n```harbormaster-visualization\ngeo_map\n```\n\n```harbormaster-visualization\ngeo_xy\n```\n\n```harbormaster-visualization\ngeo_heat\n```";
      await page.route(
        "**/workspaces/ws_one/analysis/artifacts/geo_**",
        async (route) => {
          const url = new URL(route.request().url());
          const heatmap = url.pathname.includes("geo_heat");
          const geographic = heatmap || url.pathname.includes("geo_map");
          if (url.pathname.endsWith("/data"))
            return route.fulfill({
              json: {
                columns: [
                  { name: "x", type: "DOUBLE" },
                  { name: "y", type: "DOUBLE" },
                  { name: "sensor", type: "VARCHAR" },
                ],
                rows: geographic
                  ? [
                      [-0.12, 51.5, "Above Ground"],
                      [-0.115, 51.502, "Ground Plane"],
                    ]
                  : [[451000, 120000, "Sensor A"]],
                next_cursor: null,
                has_more: true,
                truncated: false,
                sampled: true,
              },
            });
          return route.fulfill({
            json: {
              schema_version: "1.0",
              artifact_id: heatmap
                ? "geo_heat"
                : geographic
                  ? "geo_map"
                  : "geo_xy",
              type: "geo",
              title: heatmap
                ? "Observation density"
                : geographic
                  ? "Geographic map"
                  : "Cartesian display",
              data: { source_type: "dataset", reference: "dataset_coords" },
              visualization: {
                geometry: "point",
                ...(heatmap ? { layer: "heatmap", radius_px: 48 } : {}),
                coordinate_system: geographic
                  ? { type: "geographic", crs: "EPSG:4326" }
                  : { type: "cartesian" },
                encoding: heatmap
                  ? { x: "x", y: "y", group: "sensor" }
                  : { x: "x", y: "y", color: "sensor" },
                view: {
                  mode: geographic ? "map" : "cartesian",
                  auto_fit: true,
                },
              },
            },
          });
        },
      );
      const provider = "https://tiles.openfreemap.org";
      let tileRequests = 0;
      let online = true;
      await page.route(`${provider}/**`, (route) => {
        if (!online) return route.abort("internetdisconnected");
        if (route.request().url().endsWith("/styles/positron")) {
          return route.fulfill({
            json: {
              version: 8,
              sources: {
                streets: {
                  type: "raster",
                  tiles: [`${provider}/fixture/{z}/{x}/{y}.png`],
                  attribution: "Fixture street tiles",
                },
              },
              layers: [{ id: "streets", type: "raster", source: "streets" }],
            },
          });
        }
        tileRequests++;
        return route.fulfill({
          contentType: "image/png",
          body: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNYsGABAAPEAeGUtBWxAAAAAElFTkSuQmCC",
            "base64",
          ),
        });
      });
      await page.goto("/app/projects/A/work?work=work_one");
      const map = page.getByRole("region", { name: "Geographic map" });
      await expect(map.locator(".maplibregl-canvas")).toBeVisible();
      await expect.poll(() => tileRequests).toBeGreaterThan(0);
      await expect(map.locator(".maplibregl-ctrl-attrib")).toContainText(
        "Fixture street tiles",
      );
      await expect(
        map.getByRole("button", { name: "Show detailed tiles" }),
      ).toHaveCount(0);
      await expect(map.getByText("Showing a sample of 2 rows.")).toBeVisible();
      await map.getByRole("button", { name: "Zoom in" }).click();

      const layers = map.getByRole("group", { name: "Map layers" });
      const aboveGround = layers.getByRole("checkbox", {
        name: "Above Ground",
      });
      const groundPlane = layers.getByRole("checkbox", {
        name: "Ground Plane",
      });
      const canvas = await map.locator(".maplibregl-canvas").elementHandle();
      await expect(aboveGround).toBeChecked();
      await aboveGround.uncheck();
      await expect(groundPlane).toBeChecked();
      await expect(aboveGround).not.toBeChecked();
      await aboveGround.check();

      const xy = page.getByRole("region", { name: "Cartesian display" });
      await expect(xy.locator("canvas")).toBeVisible();
      await expect(xy.locator(".maplibregl-canvas")).toHaveCount(0);
      await expect(async () => {
        await xy.locator("canvas").click();
        await expect(xy.getByText("Sensor A", { exact: true })).toBeVisible({
          timeout: 1000,
        });
      }).toPass({ timeout: 10000 });
      const density = page.getByRole("region", { name: "Observation density" });
      await expect(density.locator(".maplibregl-canvas")).toBeVisible();
      const densityLayers = density.getByRole("group", { name: "Map layers" });
      await expect(
        densityLayers.getByRole("checkbox", { name: "Above Ground" }),
      ).toBeChecked();
      await densityLayers
        .getByRole("checkbox", { name: "Ground Plane" })
        .uncheck();
      await expect(
        densityLayers.getByRole("checkbox", { name: "Above Ground" }),
      ).toBeChecked();
      await expect(density.locator(".maplibregl-ctrl-attrib")).toContainText(
        "Fixture street tiles",
      );
      await expect(
        density.getByText(
          /Using the compatibility heatmap renderer|Density is scaled separately|EPSG:4326/,
        ),
      ).toHaveCount(0);
      await expect(aboveGround).toBeChecked();
      expect(
        await map
          .locator(".maplibregl-canvas")
          .evaluate((node, old) => node === old, canvas),
      ).toBe(true);

      online = false;
      await page.reload();
      await expect(
        map.getByText(
          "Detailed tiles are unavailable. Showing the offline map.",
        ),
      ).toBeVisible();
      await expect(map.locator(".maplibregl-ctrl-attrib")).toContainText(
        "Natural Earth",
      );
      expect(f.errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });
}

test("analysis renders chart colors and pie percentages", async ({ page }) => {
  const f = await conversationFixture(page, "awaiting_review");
  const specs = {
    chart_fur: {
      title: "Fur color observations",
      visualization: {
        chart_type: "bar",
        encoding: {
          x: { field: "category", type: "nominal" },
          y: { field: "count", type: "quantitative" },
        },
        style: {
          category_colors: { Cinnamon: "#d98d59" },
          gridlines: { y: false },
        },
      },
    },
    chart_line: {
      title: "Observations over time",
      visualization: {
        chart_type: "line",
        encoding: {
          x: { field: "category", type: "nominal" },
          y: { field: "count", type: "quantitative", label: "Observations" },
        },
        style: { series_colors: { Observations: "#678fdd" } },
      },
    },
    chart_share: {
      title: "Share of observations by fur color",
      visualization: {
        chart_type: "pie",
        encoding: { category: "category", value: "count" },
        style: { category_colors: { Cinnamon: "#d98d59" } },
      },
    },
  };
  f.state.reply = Object.keys(specs)
    .map((id) => "```harbormaster-visualization\n" + id + "\n```")
    .join("\n\n");
  await page.route(
    "**/workspaces/ws_one/analysis/artifacts/chart_**",
    (route) => {
      const path = new URL(route.request().url()).pathname.split("/");
      const data = path.at(-1) === "data";
      const id = path.at(data ? -2 : -1) as keyof typeof specs;
      return route.fulfill({
        json: data
          ? {
              columns: [
                { name: "category", type: "VARCHAR" },
                { name: "count", type: "BIGINT" },
              ],
              rows: [
                ["Cinnamon", 20],
                ["Gray", 80],
              ],
              next_cursor: null,
              has_more: false,
              sampled: false,
              truncated: false,
            }
          : {
              schema_version: "1.0",
              artifact_id: id,
              type: "chart",
              data: { source_type: "query_result", reference: "result_counts" },
              ...specs[id],
            },
      });
    },
  );
  await page.goto("/app/projects/A/work?work=work_one");
  const bars = page.getByRole("region", { name: specs.chart_fur.title });
  await expect(bars.locator("svg path[fill='#d98d59']")).toBeVisible();
  const line = page.getByRole("region", { name: specs.chart_line.title });
  await expect(
    line.locator("svg path[stroke='#678fdd']").first(),
  ).toBeVisible();
  const pie = page.getByRole("region", { name: specs.chart_share.title });
  await expect(pie.locator("svg path[fill='#d98d59']").first()).toBeVisible();
  await expect(pie.getByText("80%", { exact: true })).toBeVisible();
  const label = bars.getByText("Cinnamon", { exact: true });
  await expect(label).toHaveAttribute("fill", "#b4becd");
  await page.getByRole("button", { name: "Switch to light theme" }).click();
  await expect(label).toHaveAttribute("fill", "#4e5b6c");
  expect(f.errors).toEqual([]);
});

test("worker visualizations persist across runs and can be deleted individually", async ({
  page,
}) => {
  const f = await conversationFixture(page, "awaiting_review");
  f.item.kind = "data-science";
  f.state.reply = "```harbormaster-visualization\nchart_original\n```";
  const titles: Record<string, string> = {
    chart_original: "Original temperature chart",
    chart_followup: "Follow-up temperature chart",
  };
  const registered = new Set(["chart_original"]);
  const customDetails = new Map<
    string,
    { title?: string; description?: string }
  >();
  await page.route("**/projects/A/analysis/visualization-details", (route) => {
    if (route.request().method() === "POST") {
      const { worker_id, artifact_id, title, description } = route
        .request()
        .postDataJSON();
      expect(worker_id).toBe("ws_one");
      expect(registered.has(artifact_id)).toBe(true);
      const changed = { ...customDetails.get(artifact_id), title, description };
      customDetails.set(artifact_id, changed);
      return route.fulfill({ json: { worker_id, artifact_id, ...changed } });
    }
    return route.fulfill({
      json: {
        titles: [...customDetails].map(([artifact_id, changes]) => ({
          worker_id: "ws_one",
          artifact_id,
          ...changes,
        })),
      },
    });
  });
  await page.route(
    "**/workspaces/ws_one/analysis/artifacts?project_id=A",
    (route) =>
      route.fulfill({
        json: {
          items: [...registered].map((artifact_id) => ({
            artifact_id,
            title: titles[artifact_id],
            type: "chart",
          })),
        },
      }),
  );
  await page.route(
    "**/workspaces/ws_one/analysis/artifacts/chart_**",
    (route) => {
      const path = new URL(route.request().url()).pathname.split("/");
      if (path.at(-1) === "delete") {
        expect(route.request().method()).toBe("POST");
        registered.delete(path.at(-2)!);
        return route.fulfill({ json: { deleted: true } });
      }
      const data = path.at(-1) === "data";
      const id = path.at(data ? -2 : -1)!;
      if (!registered.has(id))
        return route.fulfill({
          status: 404,
          json: { code: "NOT_FOUND_OR_FORBIDDEN" },
        });
      return route.fulfill({
        json: data
          ? {
              columns: [
                { name: "x", type: "DOUBLE" },
                { name: "y", type: "DOUBLE" },
              ],
              rows: [
                [1, 10],
                [2, 12],
              ],
              next_cursor: null,
              has_more: false,
              truncated: false,
              sampled: false,
            }
          : {
              schema_version: "1.0",
              artifact_id: id,
              type: "chart",
              title: titles[id],
              description: "Agent description.",
              data: {
                source_type: "query_result",
                reference: "result_temperature",
              },
              visualization: {
                chart_type: "line",
                encoding: {
                  x: { field: "x", type: "quantitative" },
                  y: { field: "y", type: "quantitative" },
                },
              },
            },
      });
    },
  );

  await page.goto("/app/projects/A/work?work=work_one&view=workspace");
  const visualization = page.getByRole("region", {
    name: titles.chart_original,
  });
  const chart = visualization.locator("[data-analysis-plot]");
  await expect(chart).toBeVisible();
  const chartHeight = (await chart.boundingBox())!.height;
  await visualization.getByRole("button", { name: "Enter fullscreen" }).click();
  await expect(visualization.and(page.locator(":fullscreen"))).toBeVisible();
  expect((await chart.boundingBox())!.height).toBeGreaterThan(chartHeight);
  await visualization.getByRole("button", { name: "Exit fullscreen" }).click();
  await expect(visualization.and(page.locator(":fullscreen"))).toHaveCount(0);
  const editDetails = visualization.getByRole("button", {
    name: "Edit visualization details",
  });
  const dialog = page.getByRole("dialog", {
    name: "Edit visualization details",
  });
  const input = dialog.getByRole("textbox", { name: "Title" });
  const description = dialog.getByRole("textbox", { name: "Description" });
  await editDetails.click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(titles.chart_original);
  await input.fill("Discard this edit");
  await input.press("Escape");
  await expect(editDetails).toBeFocused();
  await editDetails.click();
  await expect(input).toHaveValue(titles.chart_original);
  await expect(description).toHaveValue("Agent description.");
  await input.fill("a".repeat(201));
  await expect(
    dialog.getByRole("button", { name: "Save changes" }),
  ).toBeDisabled();
  const renamedTitle = "Morning temperature";
  await input.fill("  " + renamedTitle + "  ");
  await description.fill("Two morning readings.\nTaken before sunrise.");
  await input.press("Enter");
  await expect(dialog).toHaveCount(0);
  const original = page.getByRole("region", { name: renamedTitle });
  await expect(
    original.getByText("Two morning readings. Taken before sunrise."),
  ).toBeVisible();
  await expect(
    original.getByRole("button", { name: "Save visualization" }),
  ).toHaveCount(0);
  const library = page.getByRole("region", {
    name: "Task workspace",
    exact: true,
  });
  await expect(original.locator('div[role="img"] svg')).toBeVisible();
  await library.getByRole("button", { name: "New visualization" }).click();
  const composer = page.getByRole("textbox", { name: "Message to your agent" });
  await expect(composer).toBeFocused();
  await library.getByRole("button", { name: "Actions", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Ask about this result", exact: true })
    .click();
  await expect(composer).toHaveValue(/Explain visualization chart_original/);
  await expect(page.locator('[data-slot="dropdown-menu-content"]')).toHaveCount(
    0,
  );
  await composer.clear();
  await library.getByRole("button", { name: "Actions", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Ask agent to edit", exact: true })
    .click();
  await expect(composer).toBeFocused();
  await expect(
    page.getByText("Editing Morning temperature", { exact: true }),
  ).toBeVisible();
  const send = page.getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeDisabled();
  await composer.fill("Use a dashed line.");
  await send.click();
  await expect.poll(() => f.item.latest_attempt_id).toBe("attempt_2");
  const request = f.posts.find(({ path }) => path.endsWith("/continue"));
  expect(request?.body.instruction).toContain(
    "workbench-analysis artifact chart_original",
  );
  expect(request?.body.instruction).toContain(
    "register a new artifact ID on this worker",
  );
  expect(request?.body.instruction).toContain("Use a dashed line.");
  expect(request?.body.workspace_id).toBeUndefined();
  const activity = library.getByRole("button", { name: "View activity" });
  await expect(activity).toBeVisible();
  await expect(original.locator("[data-analysis-plot]")).toBeInViewport();
  registered.add("chart_followup");
  f.state.reply = "```harbormaster-visualization\nchart_followup\n```";
  f.finish();
  await expect(original).toHaveCount(0);
  const followup = page.getByRole("region", { name: titles.chart_followup });
  await expect(followup.locator('div[role="img"] svg')).toBeVisible();
  await page.reload();
  await expect(library.getByRole("listitem")).toHaveCount(2);
  const originalItem = library.getByRole("button", {
    name: renamedTitle,
    exact: true,
  });
  await originalItem.click();
  await expect(originalItem).toHaveAttribute("aria-pressed", "true");
  await expect(original.locator('div[role="img"] svg')).toBeVisible();
  await expect(
    original.getByText("Two morning readings. Taken before sunrise."),
  ).toBeVisible();
  const sidebarDelete = library.getByRole("button", {
    name: `Delete visualization: ${renamedTitle}`,
  });
  const confirmation = page.getByRole("dialog", {
    name: "Delete visualization",
  });
  await sidebarDelete.click();
  await expect(confirmation.getByText("Morning temperature")).toBeVisible();
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect(originalItem).toBeVisible();
  await sidebarDelete.click();
  await confirmation
    .getByRole("button", { name: "Delete visualization" })
    .click();
  await expect(confirmation).toHaveCount(0);
  await expect(originalItem).toHaveCount(0);
  expect([...registered]).toEqual(["chart_followup"]);
  await page.reload();
  await expect(originalItem).toHaveCount(0);
  await expect(followup.locator('div[role="img"] svg')).toBeVisible();
  expect(f.errors).toEqual([]);
});

test("groups captured revisions under a single task report", async ({
  page,
}) => {
  const f = await conversationFixture(page, "awaiting_review");
  f.item.kind = "data-science";
  f.state.reply = "Created the report in `reports/field-report.md`.";
  f.addRun("attempt_1");
  f.finish();
  for (const attempt of f.attempts) attempt.artifacts = [];
  const previous = "# First field report\n\nFirst captured observations.\n";
  const completed =
    "# Completed field report\n\n## Findings\n\nMorning readings were higher.\n\n" +
    "| Location | Count |\n| --- | --- |\n| North | 15 |\n\n" +
    "```harbormaster-visualization\nchart_field\n```\n\n## Interpretation\n\nSampling was uneven.\n\n" +
    Array.from(
      { length: 45 },
      (_, index) => `Field note ${index + 1}.\n\n`,
    ).join("");
  let releaseRefresh!: () => void;
  const refreshReady = new Promise<void>((resolve) => {
    releaseRefresh = resolve;
  });
  await page.route("**/work-items/work_one/files?project_id=A", (route) => {
    expect(route.request().method()).toBe("GET");
    return route.fulfill({
      json: { paths: ["reports/report-from-another-task.md"] },
    });
  });
  await page.route(
    "**/work-items/work_one/attempts/*/changes?project_id=A",
    async (route) => {
      const url = route.request().url();
      const earlier = url.includes("/attempt_1/");
      const updated = url.includes("/attempt_3/");
      if (updated) await refreshReady;
      return route.fulfill({
        json: {
          files: [
            {
              path: "reports/field-report.md",
              status: earlier ? "A" : "M",
              source: Buffer.from(
                earlier
                  ? previous
                  : updated
                    ? completed.replace("Field note 45.", "Updated field note.")
                    : completed,
              ).toString("base64"),
            },
            ...(earlier
              ? []
              : [
                  {
                    path: "reports/second-report.md",
                    status: "A",
                    source: Buffer.from(
                      "# Second field report\n\nAnother investigation.\n",
                    ).toString("base64"),
                  },
                ]),
          ],
        },
      });
    },
  );
  await page.route(
    "**/workspaces/ws_one/analysis/artifacts/chart_field**",
    (route) => {
      expect(
        new URL(route.request().url()).searchParams.get("project_id"),
      ).toBe("A");
      return route.fulfill({
        json:
          route.request().method() === "POST"
            ? {
                columns: [
                  { name: "hour", type: "DOUBLE" },
                  { name: "count", type: "DOUBLE" },
                ],
                rows: [
                  [9, 15],
                  [11, 5],
                ],
                next_cursor: null,
                has_more: false,
                truncated: false,
                sampled: false,
              }
            : {
                schema_version: "1.0",
                artifact_id: "chart_field",
                type: "chart",
                title: "Counts by hour",
                data: {
                  source_type: "query_result",
                  reference: "result_field",
                },
                visualization: {
                  chart_type: "line",
                  encoding: {
                    x: { field: "hour", type: "quantitative" },
                    y: { field: "count", type: "quantitative" },
                  },
                },
              },
      });
    },
  );

  await page.goto("/app/projects/A/work?work=work_one&view=report");
  const article = page.getByRole("article", {
    name: "Report content",
  });
  await expect(
    article.getByRole("heading", { name: "Completed field report" }),
  ).toBeVisible();
  const reportList = page.getByRole("complementary", { name: "Reports" });
  await expect(reportList.getByRole("listitem")).toHaveCount(2);
  const version = page.getByRole("combobox", { name: "Report version" });
  await expect(version.locator("option:checked")).toHaveText(
    "Version 2 (latest)",
  );
  await expect(page.getByRole("button", { name: "Copy to wiki" })).toHaveCount(
    0,
  );
  const copy = page.getByRole("menuitem", { name: "Copy to wiki" });
  const edit = page.getByRole("button", { name: "Edit report", exact: true });
  const download = page.getByRole("button", { name: "Export", exact: true });
  await expectAlignedControls(version, edit, download);
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 360, height: 780 });
  await expect(version).toBeInViewport();
  await expectAlignedControls(version, edit, download);
  await expect(download).toBeInViewport({ ratio: 1 });
  await download.click();
  await expect(copy).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await page.setViewportSize(desktop);
  await version.selectOption({ label: "Version 1" });
  await expect(article.getByText("First captured observations.")).toBeVisible();
  await expect(edit).toHaveCount(0);
  await expect(reportList.getByRole("listitem")).toHaveCount(2);
  await version.selectOption("latest");
  await expect(
    article.getByText("Morning readings were higher."),
  ).toBeVisible();
  await expect(
    article.getByRole("cell", { name: "15", exact: true }),
  ).toBeVisible();
  await expect(
    article.getByRole("img", { name: "Counts by hour" }),
  ).toBeVisible();
  await expect(article.getByText("Sampling was uneven.")).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Findings (Markdown)" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const [markdown] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("menuitem", { name: "Download Markdown" }).click(),
  ]);
  expect(markdown.suggestedFilename()).toBe("completed-field-report.md");
  expect(await readFile((await markdown.path())!, "utf8")).toBe(completed);
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const [html] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("menuitem", { name: "Download HTML" }).click(),
  ]);
  expect(await readFile((await html.path())!, "utf8")).toContain(
    "data:image/svg+xml,",
  );
  const scroller = page.getByRole("region", { name: "Report body" });
  const chart = article.getByRole("img", { name: "Counts by hour" });
  await chart.evaluate((img) => {
    img.dataset.scrollTest = "original";
  });
  const position = await scroller.evaluate((element) => {
    element.scrollTop = 1100;
    return element.scrollTop;
  });
  expect(position).toBeGreaterThan(500);
  try {
    const refreshing = page.waitForRequest(
      "**/attempts/attempt_3/changes?project_id=A",
    );
    f.addRun("attempt_2");
    f.finish();
    f.attempts.at(-1)!.artifacts = [];
    await refreshing;
    await expect(
      article.getByText("Field note 45.", { exact: true }),
    ).toBeAttached();
    expect(await scroller.evaluate((element) => element.scrollTop)).toBe(
      position,
    );
  } finally {
    releaseRefresh();
  }
  await expect(
    article.getByText("Updated field note.", { exact: true }),
  ).toBeAttached();
  await expect(version.locator("option:checked")).toHaveText(
    "Version 3 (latest)",
  );
  expect(await scroller.evaluate((element) => element.scrollTop)).toBe(
    position,
  );
  await expect(chart).toHaveAttribute("data-scroll-test", "original");

  await page
    .getByRole("button", { name: "Second field report", exact: true })
    .click();
  await expect(article.getByText("Another investigation.")).toBeVisible();
  await page
    .getByRole("button", { name: "Completed field report", exact: true })
    .click();
  await edit.press("Enter");
  await expect(page.getByRole("textbox", { name: "Report title" })).toHaveValue(
    "Completed field report",
  );
  await expect(
    page.getByRole("textbox", { name: "Findings (Markdown)" }),
  ).toContainText("Morning readings were higher.");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    article.getByRole("heading", { name: "Completed field report" }),
  ).toBeVisible();

  await page.goto(
    "/app/projects/A/work?work=work_one&attempt=attempt_1&view=report",
  );
  await expect(
    article.getByRole("heading", { name: "First field report" }),
  ).toBeVisible();
  await expect(article.getByText("First captured observations.")).toBeVisible();
  await page.route("**/projects/A/design-room", (route) =>
    route.fulfill({ json: { project_id: "A", revision: 1, elements: [] } }),
  );
  await page.route("**/projects/A/files**", (route) => {
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: { items: [] } });
  });
  await download.press("Enter");
  await expect(copy).toBeVisible();
  await page.keyboard.press("End");
  await expect(copy).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Page title")).toHaveValue("First field report");
  await expect(page.getByLabel("Page Markdown")).toHaveValue(previous);
  await expect(
    page.getByRole("button", { name: "Publish page" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.goto("/app/projects/A/work?work=work_one&view=report");
  await expect(
    article.getByRole("heading", { name: "Completed field report" }),
  ).toBeVisible();
  await download.click();
  await copy.click();
  await expect(page.getByLabel("Page Markdown")).toHaveValue(
    /ws_one\/chart_field/,
  );
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(
    article.getByRole("img", { name: "Counts by hour" }),
  ).toBeVisible();
  expect(f.errors).toEqual([]);
});

test("opens and revises a report visualization from the unified Analysis workspace", async ({
  page,
}) => {
  const f = await conversationFixture(page, "awaiting_review");
  f.item.kind = "data-science";
  const path = "reports/squirrel-report.md";
  f.state.reply = `Created the report in [Squirrel report](${path}).`;
  const fence = (ref: string) =>
    "```harbormaster-visualization\n" + ref + "\n```";
  const markdown = [
    "# Squirrel report",
    fence("density"),
    fence("ws_one/fur"),
    fence("ws_one/density"),
  ].join("\n\n");
  await page.route(
    "**/work-items/work_one/attempts/*/changes?project_id=A",
    (route) =>
      route.fulfill({
        json: {
          files: [
            {
              path,
              status: "A",
              source: Buffer.from(markdown).toString("base64"),
            },
          ],
        },
      }),
  );
  const titles: Record<string, string> = {
    density: "Squirrel density",
    fur: "Fur colors",
  };
  await page.route("**/projects/A/analysis/visualization-details", (route) =>
    route.fulfill({ json: { titles: [] } }),
  );
  await page.route(
    "**/workspaces/ws_one/analysis/artifacts?project_id=A",
    (route) =>
      route.fulfill({
        json: {
          items: Object.entries(titles).map(([artifact_id, title]) => ({
            artifact_id,
            title,
            type: "table",
          })),
        },
      }),
  );
  await page.route("**/workspaces/ws_one/analysis/artifacts/**", (route) => {
    const artifactID = new URL(route.request().url()).pathname
      .split("/")
      .at(-1)!;
    return route.fulfill({
      json:
        route.request().method() === "GET"
          ? {
              schema_version: "1.0",
              artifact_id: artifactID,
              type: "table",
              title: titles[artifactID],
              data: {
                source_type: "query_result",
                reference: "result_squirrels",
              },
              visualization: { page_size: 25 },
            }
          : {
              columns: [{ name: "Count", type: "BIGINT" }],
              rows: [[3]],
              next_cursor: null,
              has_more: false,
              truncated: false,
              sampled: false,
            },
    });
  });
  const reportWrites: { markdown: string }[] = [];
  await page.route("**/work-items/work_one/reports", (route) => {
    reportWrites.push(route.request().postDataJSON());
    return route.fulfill({ json: { path } });
  });
  await page.goto("/app/projects/A/work?work=work_one&view=workspace");
  const library = page.getByRole("region", {
    name: "Task workspace",
    exact: true,
  });
  const results = library.getByRole("list", { name: "Visualization list" });
  await expect(results.getByRole("listitem")).toHaveCount(2);
  const explorerHeading = library.getByRole("heading", {
    name: "Explore data",
  });
  const visualizationsHeading = library.getByRole("heading", {
    name: "Visualizations",
    exact: true,
  });
  await expect(explorerHeading).toBeVisible();
  await expect(visualizationsHeading).toBeVisible();
  const [explorerText, visualizationsText] = await explorerHeading
    .or(visualizationsHeading)
    .evaluateAll((headings) =>
      headings.map((heading) => {
        const range = document.createRange();
        range.selectNodeContents(heading);
        return range.getBoundingClientRect().left;
      }),
    );
  expect(explorerText).toBe(visualizationsText);
  const table = library.getByRole("region", { name: "Squirrel density" });
  const browseDatasets = library.getByRole("button", {
    name: "Browse datasets",
  });
  const tableHeading = table.getByRole("heading", { name: "Squirrel density" });
  await expect(browseDatasets).toBeVisible();
  await expect(tableHeading).toBeVisible();
  expect((await browseDatasets.boundingBox())?.x).toBe(
    (await tableHeading.boundingBox())?.x,
  );
  await expect(
    table.getByRole("cell", { name: "3", exact: true }),
  ).toBeVisible();
  await expect(table.getByLabel("Rows per page")).toHaveValue("25");
  await expect(
    results.getByRole("button", { name: /^Squirrel density/ }),
  ).toContainText("Used in report");
  await expect(
    results.getByRole("button", { name: /^Fur colors/ }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("group", { name: "Workspace tools" })
      .getByRole("button", { name: "Visualizations", exact: true }),
  ).toHaveCount(0);
  await conversationTool(page, "Report");
  await page.getByRole("button", { name: "Edit report", exact: true }).click();
  const picker = page.getByRole("list", {
    name: "Visualizations",
    exact: true,
  });
  await expect(picker.getByRole("listitem")).toHaveCount(2);
  await expect(
    picker.getByRole("button", { name: "Copy Markdown for Squirrel density" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Embedded results" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /Ask agent to edit/ }),
  ).toHaveCount(0);
  expect(reportWrites).toHaveLength(0);
  const findings = page.getByRole("textbox", { name: "Findings (Markdown)" });
  await findings.fill(
    (await findings.inputValue()) + "\n\nCensus observations.",
  );
  await findings.press("Control+End");
  await page.getByRole("button", { name: "Insert table" }).click();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(findings).toHaveValue(/\| Column 1 \| Column 2 \|/);
  await findings.press("Control+End");
  await page.route("**/projects/A/files**", (route) =>
    route.fulfill({ json: { items: [] } }),
  );
  await findings.evaluate(async (field) => {
    const canvas = document.createElement("canvas");
    const png = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve),
    );
    const clipboardData = new DataTransfer();
    clipboardData.items.add(
      new File([png!], "paste.png", { type: "image/png" }),
    );
    field.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  const insertImage = page.getByRole("dialog", { name: "Insert image" });
  await expect(
    insertImage.getByRole("img", { name: "Image preview" }),
  ).toBeVisible();
  await insertImage.getByRole("button", { name: "Cancel" }).click();
  expect(reportWrites).toHaveLength(0);
  await page.getByRole("button", { name: "Save and preview" }).click();
  const report = page.getByRole("article", { name: "Report content" });
  await expect(report.getByText("Census observations.")).toBeVisible();
  await expect(
    report.getByRole("columnheader", { name: "Column 2" }),
  ).toBeVisible();
  expect(reportWrites).toHaveLength(1);
  expect(reportWrites[0]).toMatchObject({
    path,
    previous: markdown,
    worker_id: "ws_one",
  });
  expect(reportWrites[0].markdown).toContain("Census observations.");
  expect(reportWrites[0].markdown).toContain(fence("ws_one/fur"));
  await page.getByRole("button", { name: "Edit report", exact: true }).click();
  await picker.getByRole("link", { name: "Fur colors" }).click();
  await expect(
    results.getByRole("button", { name: /^Fur colors/ }),
  ).toHaveAttribute("aria-pressed", "true");
  await library.getByRole("button", { name: "Actions", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Ask agent to edit in report" })
    .click();
  const composer = page.getByRole("textbox", { name: "Message to your agent" });
  await expect(composer).toBeFocused();
  await expect(page.getByText("Editing Fur colors")).toBeVisible();
  await composer.fill("Combine the rare color categories.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect
    .poll(
      () =>
        f.posts.find(({ path }) => path.endsWith("/continue"))?.body
          .instruction,
    )
    .toContain("Combine the rare color categories.");
  const instruction = f.posts.find(({ path }) => path.endsWith("/continue"))
    ?.body.instruction;
  expect(instruction).toContain('["reports/squirrel-report.md"]');
  expect(instruction).toContain("embedded references to ws_one/fur");
  expect(instruction).not.toContain("density");
  expect(f.errors).toEqual([]);
});

test("exports a report with findings, a bounded table, a chart, and a map", async ({
  playwright,
  baseURL,
}) => {
  const browser = await playwright.chromium.launch({
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  });
  try {
    const page = await browser.newPage({
      baseURL,
      acceptDownloads: true,
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const f = await conversationFixture(page, "awaiting_review");
    f.item.kind = "data-science";
    f.state.reply =
      "## Findings\n\nEarly readings were higher.\n\n```harbormaster-visualization\nold_chart\n```";
    f.attempts[0].artifacts = [];
    const files = new Map<string, string>();
    await page.route("**/work-items/work_one/files?project_id=A", (route) => {
      if (route.request().method() === "GET")
        return route.fulfill({ json: { paths: [...files.keys()] } });
      const { path } = route.request().postDataJSON();
      return route.fulfill({
        json: {
          path,
          content: Buffer.from(files.get(path)!).toString("base64"),
        },
      });
    });
    await page.route("**/work-items/work_one/reports", (route) => {
      const { path, markdown, previous, worker_id } = route
        .request()
        .postDataJSON();
      expect(worker_id).toBe("ws_one");
      expect(previous).toBe(files.get(path));
      files.set(path, markdown);
      return route.fulfill({ json: { path } });
    });
    const items = [
      {
        artifact_id: "table_readings",
        worker_id: "ws_one",
        title: "Recorded readings",
        type: "table",
      },
      {
        artifact_id: "chart_totals",
        worker_id: "ws_one",
        title: "Reading totals",
        type: "chart",
      },
      {
        artifact_id: "geo_readings",
        worker_id: "ws_two",
        title: "Reading locations",
        type: "geo",
      },
      {
        artifact_id: "flood_depth",
        worker_id: "ws_two",
        title: "Flood depth",
        type: "geo",
      },
      {
        artifact_id: "old_table",
        worker_id: "ws_old",
        title: "Archived table",
        type: "table",
      },
    ];
    await page.route("**/projects/A/analysis/visualization-details", (route) =>
      route.fulfill({
        json: {
          titles: [
            {
              worker_id: "ws_one",
              artifact_id: "chart_totals",
              description: "Checked against the source.",
            },
          ],
        },
      }),
    );
    await page.route(
      "**/workspaces/ws_one/analysis/artifacts?project_id=A",
      (route) =>
        route.fulfill({
          json: {
            items: items.filter(({ worker_id }) => worker_id === "ws_one"),
          },
        }),
    );
    await page.route("https://tiles.openfreemap.org/**", (route) =>
      route.abort(),
    );
    await page.route("**/workspaces/*/analysis/artifacts/**", (route) => {
      const url = new URL(route.request().url());
      expect(url.searchParams.get("project_id")).toBe("A");
      const path = url.pathname.split("/");
      const data = path.at(-1) === "data";
      const id = path.at(data ? -2 : -1);
      const item = items.find(({ artifact_id }) => artifact_id === id);
      if (!item || id === "old_table")
        return route.fulfill({
          status: 404,
          json: { code: "ANALYSIS_ARTIFACT_UNAVAILABLE" },
        });
      expect(url.pathname).toContain("/workspaces/" + item.worker_id + "/");
      if (id === "flood_depth") {
        return route.fulfill({
          json: data
            ? {
                columns: [],
                rows: [],
                raster: { width: 2, height: 1, float32_le: "AADAPwAAwH8=" },
                sampled: false,
                truncated: false,
                has_more: false,
                next_cursor: null,
              }
            : {
                ...item,
                schema_version: "1.0",
                data: {
                  source_type: "query_result",
                  reference: "result_depth",
                },
                timeline: { field: "stamp", frames: ["2026-01-01T00:00:00Z"] },
                visualization: {
                  geometry: "raster",
                  coordinate_system: { type: "projected", crs: "EPSG:3857" },
                  encoding: { x: "x", y: "y", value: "Depth" },
                  view: { mode: "map" },
                  width: 2,
                  height: 1,
                  bounds: [-2000, -1000, 2000, 1000],
                  domain: [0, 1.5],
                  colors: ["#ffffff", "#0000ff"],
                  unit: "m",
                },
              },
        });
      }
      if (data) {
        expect(route.request().postDataJSON()).toEqual(
          item.type === "table" ? { limit: 25 } : {},
        );
        return route.fulfill({
          json: {
            ...{
              table: {
                columns: [
                  { name: "Sensor | label", type: "VARCHAR" },
                  { name: "Count", type: "BIGINT" },
                ],
                rows: [
                  ["South <gate>", 15],
                  ["North", null],
                ],
              },
              chart: {
                columns: [
                  { name: "bin", type: "DOUBLE" },
                  { name: "count", type: "DOUBLE" },
                ],
                rows: [
                  [1, 10],
                  [2, 15],
                ],
              },
              geo: {
                columns: [
                  { name: "lon", type: "DOUBLE" },
                  { name: "lat", type: "DOUBLE" },
                  { name: "group", type: "VARCHAR" },
                ],
                rows: [
                  [-0.118, 51.5, "North"],
                  [-0.122, 51.498, "South"],
                ],
              },
            }[item.type],
            next_cursor: item.type === "table" ? "another_page" : null,
            has_more: item.type === "table",
            sampled: item.type === "geo",
            truncated: false,
          },
        });
      }
      return route.fulfill({
        json: {
          ...item,
          schema_version: "1.0",
          data: { source_type: "query_result", reference: "result_readings" },
          visualization: {
            table: { page_size: 25 },
            chart: {
              chart_type: "line",
              encoding: {
                x: { field: "bin", type: "quantitative" },
                y: { field: "count", type: "quantitative" },
              },
            },
            geo: {
              geometry: "point",
              coordinate_system: { type: "geographic", crs: "EPSG:4326" },
              encoding: { x: "lon", y: "lat", group: "group" },
              view: { mode: "map" },
            },
          }[item.type],
        },
      });
    });
    await page.goto("/app/projects/A/work?work=work_one&view=report");
    const findings = page.getByRole("textbox", { name: "Findings (Markdown)" });
    await expect(findings).toHaveValue(
      "## Findings\n\nEarly readings were higher.",
    );
    await page
      .getByRole("textbox", { name: "Report title" })
      .fill("Field report");
    await findings.fill("");
    await page.getByRole("button", { name: "Heading", exact: true }).click();
    await expect(findings).toHaveValue("## Heading");
    await expect
      .poll(() =>
        findings.evaluate((input: HTMLTextAreaElement) =>
          input.value.slice(input.selectionStart, input.selectionEnd),
        ),
      )
      .toBe("Heading");
    await page.keyboard.insertText("Findings");
    await findings.press("End");
    await findings.press("Enter");
    await findings.press("Enter");
    await page.getByRole("button", { name: "Bold", exact: true }).click();
    await expect(findings).toHaveValue("## Findings\n\n**bold text**");
    await expect
      .poll(() =>
        findings.evaluate((input: HTMLTextAreaElement) =>
          input.value.slice(input.selectionStart, input.selectionEnd),
        ),
      )
      .toBe("bold text");
    await page.keyboard.insertText("Early readings were higher.");
    for (const { title, worker_id, artifact_id } of [...items, items[1]]) {
      const snippet = [
        "```harbormaster-visualization",
        `${worker_id}/${artifact_id}`,
        "```",
      ].join("\n");
      if (worker_id === "ws_one") {
        await page
          .getByRole("button", {
            name: `Copy Markdown for ${title}`,
            exact: true,
          })
          .click();
        await expect(
          page
            .getByRole("status")
            .filter({ hasText: `Copied Markdown for ${title}.` }),
        ).toBeVisible();
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
          snippet,
        );
      } else {
        await page.evaluate(
          (value) => navigator.clipboard.writeText(value),
          snippet,
        );
      }
      const before = await findings.inputValue();
      await findings.fill(before + "\n\n");
      await findings.press("Control+End");
      await findings.press("Control+v");
      await expect(findings).toHaveValue(before + "\n\n" + snippet);
    }
    await page.getByRole("button", { name: "Save and preview" }).click();
    const report = page.getByRole("article", { name: "Report content" });
    await expect(
      report.getByRole("heading", { name: "Field report" }),
    ).toBeVisible({ timeout: 20000 });
    await expect(report.getByText("Early readings were higher.")).toBeVisible();
    await expect(
      report.getByRole("columnheader", { name: "Sensor | label" }),
    ).toBeVisible();
    await expect(
      report.getByRole("cell", { name: "South <gate>" }),
    ).toBeVisible();
    await expect(report.getByText("Showing the first 2 rows.")).toBeVisible();
    await expect(
      report.getByText("Data is unavailable on the originating worker."),
    ).toBeVisible();
    await expect(
      report.getByRole("img", { name: "Reading locations" }),
    ).toHaveAttribute("src", /^data:image\/png;/);
    await expect(report.getByText("Natural Earth")).toHaveCount(2);
    await expect(report.getByText("1.5 m")).toBeVisible();
    await expect(
      report.getByText(/2026-01-01T00:00:00Z · Depth · 2 × 1 · EPSG:3857/),
    ).toBeVisible();
    await expect(
      report.getByRole("img", { name: "Reading totals" }),
    ).toHaveCount(2);
    await expect(
      report.getByRole("img", { name: "Reading totals" }).first(),
    ).toHaveAttribute("src", /^data:image\/svg\+xml,/);

    const reportBody = page.getByRole("region", { name: "Report body" });
    const edit = page.getByRole("button", { name: "Edit report", exact: true });
    const exportButton = page.getByRole("button", {
      name: "Export",
      exact: true,
    });
    const editTop = (await edit.boundingBox())?.y;
    const exportTop = (await exportButton.boundingBox())?.y;
    await reportBody.hover();
    await page.mouse.wheel(0, 600);
    await expect
      .poll(() => reportBody.evaluate((body) => body.scrollTop))
      .toBeGreaterThan(0);
    expect((await edit.boundingBox())?.y).toBe(editTop);
    expect((await exportButton.boundingBox())?.y).toBe(exportTop);

    async function download(label: string, file: string) {
      await page.getByRole("button", { name: "Export", exact: true }).click();
      const pending = page.waitForEvent("download");
      await page.getByRole("menuitem", { name: label }).click();
      const result = await pending;
      expect(result.suggestedFilename()).toBe(file);
      return readFile((await result.path())!, "utf8");
    }
    const markdown = await download("Download Markdown", "field-report.md");
    expect(markdown).toContain("ws_one/chart_totals");
    expect(markdown).toContain("ws_two/geo_readings");
    expect(markdown).not.toContain("old_chart");
    const html = await download("Download HTML", "field-report.html");
    const offline = await browser.newPage({ offline: true });
    await offline.setContent(html);
    await expect(
      offline.getByText("Early readings were higher."),
    ).toBeVisible();
    await expect
      .poll(() =>
        offline
          .locator("figure img")
          .evaluateAll((images) =>
            images.map((image) => (image as HTMLImageElement).naturalWidth),
          ),
      )
      .toEqual([880, 880, 880, 880]);
    const flood = offline.getByRole("img", { name: "Flood depth" });
    const painted = await flood.evaluate((img: HTMLImageElement) => {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const context = canvas.getContext("2d")!;
      context.drawImage(img, 0, 0);
      // The western pixel is blue. The transparent east reveals the basemap.
      return [260, 620].map((x) => {
        const [red, , blue] = context.getImageData(x, 210, 1, 1).data;
        return blue - red > 100;
      });
    });
    expect(painted).toEqual([true, false]);
    await offline.close();

    await page.evaluate(() => {
      window.print = () => {
        throw new Error("Native PDF export must not open the print dialog");
      };
    });
    const pdf = await download("Download PDF", "field-report.pdf");
    expect(pdf.startsWith("%PDF-")).toBe(true);
    expect(pdf).toContain("/Subtype /Image");
    expect(pdf).toContain("/Type /Font");
    expect(pdf.length).toBeGreaterThan(10_000);

    await edit.click();
    await expect(
      page.getByRole("textbox", { name: "Report title" }),
    ).toHaveValue("Field report");
    await page
      .getByRole("textbox", { name: "Report title" })
      .fill("Revised field report");
    await page.getByRole("button", { name: "Save and preview" }).click();
    await expect(
      report.getByRole("heading", { name: "Revised field report" }),
    ).toBeVisible();
    expect(files.size).toBe(1);
    await page.getByRole("button", { name: "New report", exact: true }).click();
    await page.getByRole("textbox", { name: "Report title" }).fill("Follow-up");
    await findings.fill("Separately collected readings.");
    await page.getByRole("button", { name: "Save and preview" }).click();
    await expect(
      report.getByText("Separately collected readings."),
    ).toBeVisible();
    expect(files.size).toBe(2);
    await page.reload();
    await page
      .getByRole("button", { name: "Revised field report", exact: true })
      .click();
    await expect(report.getByText("Early readings were higher.")).toBeVisible();
    await page.getByRole("button", { name: "Follow-up", exact: true }).click();
    await expect(
      report.getByText("Separately collected readings."),
    ).toBeVisible();
    expect(f.errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test("selecting Research / Data Science starts in the analysis workspace", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-11-12T12:02:23Z"));
  await page.setViewportSize({ width: 1600, height: 900 });
  const f = await conversationFixture(page);
  f.item.kind = "data-science";
  await page.route("**/projects/A/analysis/datasets?**", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            dataset_id: "dataset_sensor",
            name: "sensors.csv",
            format: "csv",
            size_bytes: 32,
            sha256: "a".repeat(64),
          },
        ],
      },
    }),
  );
  await page.route("**/workspaces/ws_one/analysis/artifacts?**", (route) =>
    route.fulfill({ json: { items: [] } }),
  );
  await page.route("**/analysis/datasets/dataset_sensor/schema?**", (route) =>
    route.fulfill({
      json: {
        name: "sensors.csv",
        columns: [{ name: "reading", type: "DOUBLE" }],
      },
    }),
  );
  await page.route("**/analysis/datasets/dataset_sensor/preview?**", (route) =>
    route.fulfill({
      json: { columns: [{ name: "reading", type: "DOUBLE" }], rows: [[42]] },
    }),
  );
  await page.goto("/app/projects/A/work");
  const start = page.getByRole("button", {
    name: "Create thread",
    exact: true,
  });
  await expect(start).toBeEnabled();
  await page.getByLabel("Work profile").selectOption({
    label: "Research / Data Science",
  });
  await chooseWorker(page);
  await page
    .getByLabel("Model", { exact: true })
    .selectOption({ label: "worker-model · Codex" });
  await start.click();
  await page
    .getByLabel("Message to your agent")
    .fill("Find anomalies in the sensor readings.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const datasetList = page.getByRole("region", { name: "Project datasets" });
  const tools = page.getByRole("group", { name: "Workspace tools" });
  const workspace = page.getByRole("region", { name: "Task workspace" });
  const timer = workspace.getByRole("timer", { name: "Elapsed time" });
  const activity = workspace.getByRole("button", { name: "View activity" });
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    const picker = page.getByRole("button", { name: /^Thread view:/ });
    await expect(picker).toHaveText("Workspace");
    await expect(activity).toBeInViewport();
    await expect(timer).toHaveText("1m 23s elapsed");
    await expect(picker).toHaveCSS("height", "34px");
    await expect(page.locator(".thread-mobile-navigation")).toHaveCSS(
      "height",
      "42px",
    );
    await expect
      .poll(() => tools.evaluate((el) => el.scrollWidth - el.clientWidth), {
        message: `Workspace tools fit at ${width}px`,
      })
      .toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1600, height: 900 });
  const analysis = tools.getByRole("button", { name: "Analysis", exact: true });
  await expect(analysis).toHaveAttribute("aria-pressed", "true");
  await expect(
    tools.getByRole("button", { name: "Report", exact: true }),
  ).toBeVisible();
  await expect(
    workspace.getByText("Agent is working", { exact: true }),
  ).toBeVisible();
  await page.clock.setFixedTime(new Date("2026-11-12T12:02:24Z"));
  await expect(timer).toHaveText("1m 24s elapsed");
  const bar = workspace.locator(".analysis-progress-bar").first();
  await checkRegion(page, ".thread-workspace");
  await expect(bar).toHaveCSS("animation-name", "analysis-bar");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(bar).toHaveCSS("animation-name", "none");
  await activity.focus();
  await activity.press("Enter");
  await expect(workspace).toBeHidden();
  await expect(page.locator(".conversation-live")).toBeVisible();
  await selectThreadView(page, "Workspace");
  await expect(timer).toHaveText("1m 24s elapsed");
  await expect(datasetList).toHaveCount(0);
  await tools.getByRole("button", { name: "Datasets", exact: true }).click();
  await expect(page).toHaveURL(/view=datasets/);
  await expect(
    page.getByRole("region", { name: "Datasets page" }),
  ).toBeVisible();
  await expect(datasetList).toContainText("sensors.csv");
  await expect(
    page.getByRole("region", { name: "Task workspace" }),
  ).toBeHidden();
  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(datasetList).toHaveCount(0);
  await page.getByRole("button", { name: "Workspace", exact: true }).click();
  await expect(page).toHaveURL(/view=datasets/);
  await expect(datasetList).toContainText("sensors.csv");
  await analysis.click();
  await expect(datasetList).toHaveCount(0);
  f.finish();
  await expect(
    workspace.getByRole("heading", { name: "No visualizations yet" }),
  ).toBeVisible();
  await expect(timer).toHaveCount(0);
  await expect(
    tools.getByRole("button", { name: "Preview", exact: true }),
  ).toHaveCount(0);
  expect(f.posts.find((p) => p.path === "/ui-api/work-items")?.body.kind).toBe(
    "data-science",
  );
  const explorer = workspace.getByRole("region", { name: "Explore data" });
  const datasetSelect = explorer.getByRole("combobox", {
    name: "Dataset to explore",
  });
  await expect(datasetSelect).toHaveValue("dataset_sensor");
  const heading = (await explorer.getByRole("heading").boundingBox())!;
  const datasetControl = (await datasetSelect.boundingBox())!;
  const newVisualization = (await explorer
    .getByRole("button", { name: "New visualization" })
    .boundingBox())!;
  expect(datasetControl.y).toBe(newVisualization.y);
  expect(heading.y + heading.height / 2).toBeCloseTo(
    datasetControl.y + datasetControl.height / 2,
  );
  await explorer.getByRole("button", { name: "Profile dataset" }).click();
  const composer = page.getByRole("textbox", { name: "Message to your agent" });
  await expect(composer).toHaveValue(/Profile dataset dataset_sensor/);
  expect(f.posts.filter(({ path }) => path.endsWith("/continue"))).toHaveLength(
    1,
  );
  await composer.fill("What is the distribution of readings?");
  const analysisURL = page.url();
  await explorer.getByRole("button", { name: "Preview rows" }).click();
  const rowPreview = explorer.getByRole("region", {
    name: "Dataset schema and preview",
  });
  await expect(rowPreview.getByRole("cell", { name: "42" })).toBeVisible();
  await expect(page).toHaveURL(analysisURL);
  await expect(analysis).toHaveAttribute("aria-pressed", "true");
  await expect(datasetList).toHaveCount(0);
  await explorer.getByRole("button", { name: "Hide rows" }).click();
  await expect(rowPreview).toHaveCount(0);
  await expect(composer).toHaveValue("What is the distribution of readings?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect
    .poll(
      () =>
        f.posts.filter(({ path }) => path.endsWith("/continue"))[1]?.body
          .instruction,
    )
    .toContain("Selected dataset for this request: dataset_sensor.");
});

test("renders the geographic aggregation and shape layers", async ({
  playwright,
  baseURL,
}) => {
  const browser = await playwright.chromium.launch({
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  });
  try {
    const page = await browser.newPage({ baseURL });
    const f = await conversationFixture(page, "awaiting_review");
    f.state.reply = "```harbormaster-visualization\ngeo_layers\n```";
    const path = [
      [-0.12, 51.5],
      [-0.113, 51.51],
      [-0.103, 51.503],
    ];
    const rings = [[...path, path[0]]];
    const shapes = {
      path,
      polygon: rings,
      geojson: { type: "Polygon", coordinates: rings },
    };
    let layer:
      "grid" | "hexagon" | "contour" | "screen_grid" | keyof typeof shapes =
      "grid";
    await page.route("https://tiles.openfreemap.org/**", (route) =>
      route.abort(),
    );
    await page.route(
      "**/workspaces/ws_one/analysis/artifacts/geo_layers**",
      (route) => {
        const shape =
          layer in shapes ? (layer as keyof typeof shapes) : undefined;
        if (new URL(route.request().url()).pathname.endsWith("/data")) {
          return route.fulfill({
            json: {
              columns: shape
                ? [{ name: "shape", type: "VARCHAR" }]
                : [
                    { name: "x", type: "DOUBLE" },
                    { name: "y", type: "DOUBLE" },
                  ],
              rows: shape ? [[JSON.stringify(shapes[shape])]] : path,
              next_cursor: null,
              has_more: false,
              truncated: false,
              sampled: false,
            },
          });
        }
        return route.fulfill({
          json: {
            schema_version: "1.0",
            artifact_id: "geo_layers",
            type: "geo",
            title: "Geographic layers",
            data: { source_type: "dataset", reference: "dataset_geo" },
            visualization: {
              ...(shape
                ? { geometry: shape, encoding: { shape: "shape" } }
                : {
                    geometry: "point",
                    layer,
                    encoding: { x: "x", y: "y" },
                  }),
              coordinate_system: { type: "geographic", crs: "EPSG:4326" },
              view: { mode: "map", auto_fit: true },
            },
          },
        });
      },
    );
    for (const next of [
      "grid",
      "hexagon",
      "contour",
      "screen_grid",
      "path",
      "polygon",
      "geojson",
    ] as const) {
      layer = next;
      await page.goto("/app/projects/A/work?work=work_one");
      const map = page.getByRole("region", { name: "Geographic layers" });
      await expect(
        map.getByLabel(`Geographic ${next.replace("_", " ")}`),
      ).toBeVisible();
      await expect(map.locator(".maplibregl-ctrl-attrib")).toContainText(
        "Natural Earth",
      );
      // A click after initialization schedules another render with the deck.gl overlay.
      await map.getByRole("button", { name: "Zoom in" }).click();
      await expect(map.locator(".maplibregl-canvas")).toBeVisible();
      await expect(
        map.getByText(/geographic renderer could not draw/i),
      ).toHaveCount(0);
    }
    expect(f.errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test("recovers a completed task only after approving the recovered candidate", async ({
  page,
}) => {
  const fixture = await conversationFixture(page, "awaiting_review");
  Object.assign(fixture.item, { file_space: "worktree" });
  fixture.item.state = "completed";
  let stage = 0;
  const actions: string[] = [];
  await page.route(
    "**/ui-api/projects/A/checkouts/work_one/repository",
    async (route) => {
      const { review } = route.request().postDataJSON();
      if (review.action === "approve") {
        Object.assign(fixture.item, {
          state: "awaiting_review",
          approval: {
            attempt: "attempt_1",
            version: review.version,
            reviewer: "operator",
            at: fixture.item.updated_at,
          },
        });
      }
      if (review.action === "integrate") {
        fixture.item.state = "completed";
        expect(review.message).toBeUndefined();
        expect(review.version).toBe("a".repeat(64));
        stage = 2;
      }
      actions.push(review.action);
      await route.fulfill({
        json: {
          review: {
            version: ["a", "b", "c"][stage].repeat(64),
            files: stage === 2 ? [] : [{ path: "report.md", status: "A" }],
            uncommitted: stage === 0,
            commits_ahead: stage === 1 ? 1 : 0,
            patch: review.path ? "Report diff" : undefined,
          },
        },
      });
    },
  );
  await page.goto("/app/projects/A/work?work=work_one");
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await expect(page).toHaveURL(/view=review/);
  await page.getByRole("button", { name: "Full diff" }).click();
  await page.getByRole("button", { name: "report.md Added" }).click();
  await page.getByRole("button", { name: "Finish review" }).click();
  await expect(page.getByLabel("Commit message (optional)")).toHaveCount(0);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await page.getByRole("button", { name: "Integrate", exact: true }).click();
  await expect(page.getByLabel("Commit message (optional)")).toHaveValue("");
  await page.getByRole("button", { name: "Merge into local Main" }).click();
  await expect(
    page.getByText("No changes waiting to commit or merge."),
  ).toBeVisible();
  expect(actions.filter((action) => action !== "approval-preview")).toEqual([
    "approve",
    "integrate",
  ]);
  await page.getByRole("button", { name: "Workspace", exact: true }).click();
  await expect(
    page.getByRole("group", { name: "Workspace tools" }),
  ).toBeVisible();
});

test("shows Review and a route to files for a thread without worktree metadata", async ({
  page,
}) => {
  const fixture = await conversationFixture(page, "awaiting_review");
  await page.goto("/app/projects/A/work?work=work_one");
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await expect(page.getByText(/This thread uses worker files/)).toBeVisible();
  await page.getByRole("button", { name: "Open thread files" }).click();
  await expect(page).toHaveURL(/view=files/);
  expect(fixture.posts.filter((p) => p.path.endsWith("/repository"))).toEqual(
    [],
  );
});

test("previews discard and closes the reviewed revision only after confirmation", async ({
  page,
}) => {
  const fixture = await conversationFixture(page, "awaiting_review");
  Object.assign(fixture.item, { file_space: "worktree", reviewer_id: "sam" });
  const discarded: unknown[] = [];
  await page.route(
    "**/ui-api/projects/A/checkouts/work_one/repository",
    async (route) => {
      const { review } = route.request().postDataJSON();
      if (review.action === "discard") {
        discarded.push(review);
        fixture.item.state = "closed";
        fixture.attempts[0].review_state = "closed";
      }
      await route.fulfill({
        json: {
          review: {
            version: "f".repeat(64),
            files: [{ path: "report.md", status: "A" }],
            commits_ahead: 1,
          },
        },
      });
    },
  );
  await page.goto("/app/projects/A/work?work=work_one&view=review");
  await page.getByRole("button", { name: "Task settings" }).click();
  await page.getByRole("button", { name: "Discard work…" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Discard work and close task?",
  });
  await expect(dialog.getByText("report.md")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(discarded).toEqual([]);
  await page.getByRole("button", { name: "Task settings" }).click();
  await page.getByRole("button", { name: "Discard work…" }).click();
  await dialog
    .getByRole("button", { name: "Discard work and close task", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Complete task", exact: true }),
  ).toHaveCount(0);
  expect(discarded).toEqual([
    { action: "discard", attempt: "attempt_1", version: "f".repeat(64) },
  ]);
});

test("finishes a review and keeps a failed approval open", async ({ page }) => {
  const fixture = await conversationFixture(page, "awaiting_review");
  Object.assign(fixture.item, { file_space: "worktree" });
  let finished = false;
  let approvals = 0;
  await page.route(
    "**/ui-api/projects/A/checkouts/work_one/repository",
    async (route) => {
      const { review } = route.request().postDataJSON();
      if (review.action === "approve") {
        expect(review).toEqual({
          action: "approve",
          attempt: "attempt_1",
          version: "a".repeat(64),
        });
        if (++approvals === 1)
          return route.fulfill({
            status: 409,
            json: { code: "WORKTREE_MAIN_DIRTY" },
          });
        Object.assign(fixture.item, {
          approval: {
            attempt: "attempt_1",
            version: review.version,
            reviewer: "operator",
            at: fixture.item.updated_at,
          },
        });
      }
      if (review.action === "integrate") {
        expect(review).toEqual({
          action: "integrate",
          attempt: "attempt_1",
          version: "a".repeat(64),
        });
        finished = true;
        Object.assign(fixture.item, {
          approval: {
            attempt: "attempt_1",
            version: review.version,
            reviewer: "operator",
            at: fixture.item.updated_at,
            integrated_at: fixture.item.updated_at,
            integrated_by: "operator",
          },
        });
        fixture.item.state = "completed";
        fixture.attempts[0].review_state = "accepted";
      }
      return route.fulfill({
        json: {
          review: {
            version: "a".repeat(64),
            uncommitted: !finished,
            files: finished ? [] : [{ path: "report.md", status: "A" }],
          },
        },
      });
    },
  );
  await page.goto("/app/projects/A/work?work=work_one&view=files");
  await page.getByRole("button", { name: "Task settings" }).click();
  const settings = page.getByRole("dialog", { name: "Task settings" });
  await expect(
    settings.getByRole("button", { name: "Approve this revision" }),
  ).toHaveCount(0);
  await settings.getByRole("button", { name: "Review changes" }).click();
  await expect(settings).toHaveCount(0);
  await expect(page).toHaveURL(/view=review/);
  await expect(
    page.getByRole("button", { name: "Complete task", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Finish review" }).click();
  const approve = page.getByRole("button", {
    name: "Approve",
    exact: true,
  });
  await approve.click();
  await expect(page.getByText(/Main has local changes/)).toBeVisible();
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(page.getByText(/Approved by Operator/)).toBeVisible();
  expect(finished).toBe(false);
  await page.getByRole("button", { name: "Integrate", exact: true }).click();
  await page.getByRole("button", { name: "Merge into local Main" }).click();
  await expect(page.getByText("Task complete.", { exact: true })).toBeVisible();
  expect(finished).toBe(true);
});

test("Review waits for readable discussion and the current tested version", async ({
  page,
}) => {
  const fixture = await conversationFixture(page, "awaiting_review");
  Object.assign(fixture.item, { file_space: "worktree", kind: "software" });
  let available = false;
  let version = "a".repeat(64);
  const tested = version;
  await page.route("**/ui-api/projects/A/checkouts/work_one/discussion", (r) =>
    available
      ? r.fulfill({ json: { items: [] } })
      : r.fulfill({ status: 503, json: { code: "STORAGE_UNAVAILABLE" } }),
  );
  await page.route("**/ui-api/projects/A/features", (r) =>
    r.fulfill({
      json: {
        items: [
          {
            project_id: "A",
            id: "feature_one",
            title: "Retry one payment",
            stage: "accepted",
            work_ids: ["work_one"],
            brief: 1,
            snapshot: {
              versions: { work_one: tested },
              attempts: { work_one: "attempt_1" },
            },
          },
        ],
      },
    }),
  );
  await page.route(
    "**/ui-api/projects/A/checkouts/work_one/repository",
    (r) => {
      expect(r.request().postDataJSON().review.action).toBe("approval-preview");
      return r.fulfill({
        json: { review: { version, files: [], uncommitted: true } },
      });
    },
  );
  await page.goto("/app/projects/A/work?work=work_one&view=review");
  const finish = page.getByRole("button", { name: "Finish review" });
  await finish.click();
  const dialog = page.getByRole("dialog", { name: "Finish review" });
  const approve = dialog.getByRole("button", { name: "Approve", exact: true });
  await expect(dialog).toContainText("Discussion unavailable");
  await expect(dialog).not.toContainText("0 open discussions");
  await expect(approve).toBeDisabled();
  available = true;
  await dialog.getByRole("button", { name: "Retry discussion" }).click();
  await expect(approve).toBeEnabled();
  await page.keyboard.press("Escape");
  version = "b".repeat(64);
  await changeReviewSetting(page, "Refresh review");
  await expect(page.getByText(/The code or Main changed/)).toBeVisible();
  await finish.click();
  await expect(approve).toBeDisabled();
  await expect(dialog).toContainText("Prepare a new candidate");
  expect(fixture.errors).toEqual([]);
});

test("a separate reviewer can approve without integration or an agent run", async ({
  page,
}) => {
  const fixture = await conversationFixture(page, "awaiting_review");
  Object.assign(fixture.item, {
    file_space: "worktree",
    controller_id: "maya",
    reviewer_id: "sam",
  });
  await page.route("**/auth/session", (r) =>
    r.fulfill({
      json: {
        status: "authenticated",
        user: { id: "sam", email: "sam@example.com", name: "Sam" },
      },
    }),
  );
  await page.route("**/projects/A/members", (r) =>
    r.fulfill({
      json: {
        user_id: "sam",
        can_manage: false,
        items: ["sam", "maya"].map((user_id) => ({
          user_id,
          status: "active",
          role: "member",
          email: user_id + "@example.com",
        })),
      },
    }),
  );
  let version = "a".repeat(64);
  const actions: string[] = [];
  await page.route(
    "**/ui-api/projects/A/checkouts/work_one/repository",
    (r) => {
      const { review } = r.request().postDataJSON();
      if (review.action !== "approval-preview") {
        actions.push(review.action);
        expect(review).toEqual({
          action: "approve",
          version,
          attempt: "attempt_1",
          message: "One refund on retry",
        });
        Object.assign(fixture.item, {
          approval: {
            attempt: "attempt_1",
            version,
            reviewer: "sam",
            at: fixture.item.updated_at,
            note: review.message,
          },
        });
      }
      return r.fulfill({
        json: {
          review: {
            version,
            files: [{ path: "billing/refund.go", status: "M" }],
            uncommitted: true,
          },
        },
      });
    },
  );
  await page.goto("/app/projects/A/work?work=work_one&view=review");
  await page.getByRole("button", { name: "Finish review" }).click();
  await page.getByLabel(/What did you verify/).fill("One refund on retry");
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(
    page.getByText(/Waiting for maya@example.com to integrate/),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Integrate", exact: true }),
  ).toHaveCount(0);
  expect(fixture.item.state).toBe("awaiting_review");
  expect(actions).toEqual(["approve"]);
  version = "b".repeat(64);
  await changeReviewSetting(page, "Refresh review");
  await expect(page.getByText(/changed after approval/)).toBeVisible();
  await page.getByRole("button", { name: "Finish review" }).click();
  await expect(
    page.getByRole("button", { name: "Approve", exact: true }),
  ).toBeEnabled();
  expect(fixture.errors).toEqual([]);
});

test("a streamed answer stays mounted when the same text becomes the final reply", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  const attempt = f.addRun();
  await page.route("**/history/events?*", (route) => {
    const data = {
      project_id: "A",
      workspace_id: attempt.workspace_id,
      page: {
        schema_version: 1,
        high_watermark: 3,
        next_before: 0,
        records: [
          {
            id: "progress",
            seq: 3,
            episode_id: attempt.task_id,
            at: attempt.created_at,
            source: "codex",
            kind: "assistant.progress",
            content: f.state.reply,
          },
        ],
      },
    };
    return route.fulfill({
      contentType: "text/event-stream",
      body: `id: 3\nevent: history\ndata: ${JSON.stringify(data)}\n\nevent: done\ndata: {}\n\n`,
    });
  });
  await page.goto("/app/projects/A/work?work=work_one");
  const answer = page
    .locator(".conversation-feed")
    .getByText(f.state.reply, { exact: true });
  await expect(answer).toBeVisible();
  await answer.evaluate((el) => el.setAttribute("data-retained", "yes"));
  f.finish();
  await expect(
    page.getByRole("button", { name: "Read reply aloud", exact: true }),
  ).toBeVisible();
  await expect(answer).toHaveCount(1);
  await expect(answer).toHaveAttribute("data-retained", "yes");
  expect(f.errors).toEqual([]);
});

test("a temporary poll error keeps the thread in place but access loss hides it", async ({
  page,
}) => {
  const f = await conversationFixture(page, "draft");
  f.addRun();
  let status = 200;
  await page.route("**/ui-api/work-items/work_one?*", (route) =>
    status === 200
      ? route.fallback()
      : route.fulfill({
          status,
          json: {
            code:
              status === 503 ? "STORAGE_UNAVAILABLE" : "NOT_FOUND_OR_FORBIDDEN",
          },
        }),
  );
  await page.goto("/app/projects/A/work?work=work_one");
  const message = page
    .locator(".conversation-feed")
    .getByText(f.state.request, { exact: true });
  await expect(message).toBeVisible();
  await message.evaluate((el) => el.setAttribute("data-retained", "yes"));
  status = 503;
  await expect(
    page.locator(".conversation-feed").getByRole("alert").first(),
  ).toBeVisible({ timeout: 8000 });
  await expect(message).toHaveAttribute("data-retained", "yes");
  status = 200;
  await expect(
    page.locator(".conversation-feed").getByRole("alert"),
  ).toHaveCount(0);
  await expect(message).toHaveAttribute("data-retained", "yes");
  status = 404;
  await expect(page.locator(".conversation-feed")).toHaveCount(0, {
    timeout: 8000,
  });
  await expect(message).toHaveCount(0);
});
test("the ticket drawer keeps a long agent reply separate from the request", async ({
  page,
}) => {
  const fixture = await conversationFixture(page, "awaiting_review");
  fixture.state.request = "Make the button accessible";
  fixture.state.requestOnOlderPage = true;
  fixture.state.reply =
    "Updated **keyboard navigation**.\n\n" +
    "Additional details of the change.\n\n".repeat(10) +
    "Last line of the answer.";
  await page.setViewportSize({ width: 375, height: 780 });
  await page.goto("/app/projects/A/work?work=work_one&view=conversation");
  await openTaskDetails(page);
  const chat = page.getByRole("region", { name: "Private chat" });
  await expect(chat.locator("strong")).toHaveText("keyboard navigation");
  const savedRequest = "/ui-api/work-items/work_one/instruction?project_id=A";
  let requests = 0;
  page.on("request", (r) => {
    if (r.url().endsWith(savedRequest)) requests++;
  });
  const expand = chat.getByRole("button", { name: "Show full reply" });
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expand.press("Enter");
  await expect(chat.getByText("Last line of the answer.")).toBeVisible();
  await chat.getByRole("button", { name: "Show less" }).click();
  expect(requests).toBe(0);
  await chat.getByText("Your request").click();
  await expect(chat.getByText(fixture.state.request)).toBeVisible();
  expect(requests).toBe(1);
  expect(fixture.errors).toEqual([]);
});

test("collaborative review links comments to a diff, preserves replies and tracks viewed files", async ({
  page,
}) => {
  const fixture = await conversationFixture(page, "awaiting_review");
  fixture.state.request = "Build a simple GPUI app";
  fixture.state.previousAnswer = "Unfinished draft for README.md.";
  fixture.state.reply = "Updated `src/main.rs` and Cargo.toml. Ran cargo test.";
  Object.assign(fixture.item, { file_space: "worktree", kind: "desktop" });
  const files = [
    { path: "src/main.rs", status: "M" },
    { path: "Cargo.toml", status: "M" },
    { path: "README.md", status: "A", fingerprint: "c".repeat(64) },
    { path: ".gitignore", status: "A" },
    { path: "assets/kitten.png", status: "A" },
  ];
  let version = "a".repeat(64);
  const patch = `diff --git a/src/main.rs b/src/main.rs
--- a/src/main.rs
+++ b/src/main.rs
@@ -1,7 +1,11 @@
 use gpui::App;
\x20
 fn increment(value: i32) -> i32 {
-    value + 1
+    value.saturating_add(1)
 }
\x20
+fn reset() -> i32 {
+    0
+}
+
 fn main() {}`;
  const patches: Record<string, string> = {
    "src/main.rs": patch,
    "Cargo.toml": `--- a/Cargo.toml
+++ b/Cargo.toml
@@ -1,5 +1,6 @@
 [package]
 name = "counter"
-version = "0.1.0"
+version = "0.2.0"
\x20
 [dependencies]
+gpui = "0.2"`,
    "assets/kitten.png":
      "Binary files /dev/null and b/assets/kitten.png differ",
    "README.md":
      "--- /dev/null\n+++ b/README.md\n@@ -0,0 +1,2 @@\n+# Counter\n+Run with cargo run.",
    ".gitignore": "--- /dev/null\n+++ b/.gitignore\n@@ -0,0 +1 @@\n+/target",
  };
  const pixel =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNYsGABAAPEAeGUtBWxAAAAAElFTkSuQmCC";
  await page.route(
    "**/ui-api/projects/A/checkouts/work_one/repository",
    (r) => {
      const input = r.request().postDataJSON().review;
      if (input.file_side && input.path === "src/main.rs") {
        expect(input.version).toBe(version);
        const source =
          input.file_side === "after"
            ? "// New implementation"
            : "// Previous implementation";
        return r.fulfill({
          json: {
            review: {
              version,
              file: {
                path: input.path,
                content: Buffer.from(source).toString("base64"),
              },
            },
          },
        });
      }
      if (input.file_side) {
        expect(input).toEqual({
          action: "approval-preview",
          path: "assets/kitten.png",
          version,
          file_side: "after",
        });
        return r.fulfill({
          json: {
            review: { version, file: { path: input.path, content: pixel } },
          },
        });
      }
      return r.fulfill({
        json: {
          review: {
            files,
            version,
            uncommitted: true,
            patch: patches[input.path],
          },
        },
      });
    },
  );
  const notes: {
    id: string;
    messages: {
      text: string;
      author: string;
      at: string;
      resolution?: boolean;
    }[];
    resolved_by?: string;
  }[] = [];
  await page.route(
    "**/ui-api/projects/A/checkouts/work_one/discussion",
    (r) => {
      if (r.request().method() === "POST") {
        const input = r.request().postDataJSON();
        const note = {
          text: input.text,
          author: "operator",
          at: "2026-11-12T12:00:00Z",
        };
        if (input.action === "comment" && !input.path) {
          expect(input).toMatchObject({ attempt: "attempt_1", version });
          expect(input.blocking).toBeUndefined();
          notes.push({ ...input, id: "question", messages: [note] });
        } else if (input.action === "comment") {
          expect(input).toMatchObject({
            path: "src/main.rs",
            line: { start: 4, end: 5, side: "after" },
            blocking: true,
            attempt: "attempt_1",
            version,
          });
          notes.push({ ...input, id: "comment_one", messages: [note] });
        } else {
          expect(input.thread).toBe("comment_one");
          if (input.action === "reply") notes[0].messages.push(note);
          else {
            if (input.action === "resolve") {
              expect(input.text).toBe("Verified the upper limit.");
              notes[0].messages.push({ ...note, resolution: true });
            }
            notes[0].resolved_by =
              input.action === "resolve" ? "operator" : undefined;
          }
        }
      }
      return r.fulfill({ json: { items: notes } });
    },
  );
  await page.setViewportSize({ width: 1290, height: 880 });
  await page.goto("/app/projects/A/work?work=work_one&view=review");
  const overview = page.getByRole("region", { name: "AI review" });
  await expect(overview).toContainText("Ran cargo test.");
  await expect(overview).not.toContainText("Unfinished draft");
  await expect(overview.getByText("Private")).toBeVisible();
  await page.getByRole("button", { name: "Full diff" }).click();
  const main = page.getByRole("article", { name: "src/main.rs" });
  await expect(main.getByRole("region", { name: "Git diff" })).toBeVisible();
  await expect(page.getByText("Proposed changes")).toHaveCount(0);
  await expect(page.getByText("Latest handoff")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Refresh review" }),
  ).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Diff layout" })).toHaveCount(0);
  await openTaskDetails(page);
  const brief = page.getByRole("region", { name: "Review actions" });
  const update = page.getByRole("region", { name: "Private chat" });
  await expect(update).toContainText("Ran cargo test.");
  await expect(update).not.toContainText("Unfinished draft");
  await expect(update.getByText("Private")).toBeVisible();
  await update.getByText("Your request").click();
  await expect(update.getByText("Build a simple GPUI app")).toBeVisible();
  await expect(brief).toContainText("Application code changed");
  await expect(brief).toContainText("2/5");
  await expect(brief.getByRole("button", { name: /^Review / })).toHaveCount(1);
  await brief.getByRole("button", { name: "Review src/main.rs" }).click();
  await expect(brief).toHaveCount(0);
  await main
    .getByRole("button", { name: "Open full file src/main.rs" })
    .click();
  const viewer = page.getByRole("dialog", { name: "Reviewed file" });
  await expect(viewer.getByLabel("File contents")).toContainText(
    "New implementation",
  );
  await viewer.getByRole("button", { name: "Before" }).click();
  await expect(viewer.getByLabel("File contents")).toContainText(
    "Previous implementation",
  );
  await viewer.getByRole("button", { name: "Wrap lines" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Task settings" }).click();
  await expect(
    page.getByRole("button", { name: "Wrap lines" }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Wrap lines" }).click();
  await page.keyboard.press("Escape");
  await main.locator("diffs-container [data-line='4']").last().hover();
  await main
    .locator("[data-gutter-utility-slot] button")
    .click({ timeout: 3500 });
  await expect(
    page.getByLabel("Review comment", { exact: true }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Cancel comment target" }).click();
  await page.getByRole("button", { name: "Close discussion" }).click();
  await main.getByRole("button", { name: "Clear selection" }).click();
  const desk = page.getByRole("region", { name: "Worktree review" });
  await expect(desk.getByText("Choose reviewer", { exact: true })).toHaveCount(
    0,
  );
  const image = desk.getByRole("article", { name: "assets/kitten.png" });
  await expect(image.getByText("1 × 1")).toBeVisible();
  await image
    .getByRole("button", { name: "Enlarge assets/kitten.png (After)" })
    .click();
  await expect(
    page.getByRole("dialog").getByRole("img", { name: "assets/kitten.png" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  const downloaded = page.waitForEvent("download");
  await image
    .getByRole("link", { name: "Download assets/kitten.png (After)" })
    .click();
  expect((await downloaded).suggestedFilename()).toBe("kitten.png");
  await page.getByRole("button", { name: "Task settings" }).click();
  const split = page.getByRole("button", { name: "Split", exact: true });
  await split.click();
  await expect(split).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  const before = main.locator("[data-deletions] [data-column-number]");
  await before.nth(1).dragTo(before.nth(3));
  await expect(main.getByText("Before L2–4")).toBeVisible();
  await main.getByRole("button", { name: "Clear selection" }).click();
  await changeReviewSetting(page, "Unified");
  await page.getByLabel("Viewed README.md").check();
  await expect(
    page.getByRole("heading", { name: "1 of 5 files viewed" }),
  ).toBeVisible();
  await page.getByLabel("Unviewed files only").check();
  await expect(
    page.getByRole("button", { name: "README.md Added" }),
  ).toHaveCount(0);
  await page.getByLabel("Unviewed files only").uncheck();
  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "Full diff" }).click();
  await expect(page.getByLabel("Viewed README.md")).toBeChecked();
  await page.getByPlaceholder("Filter files…").fill("kitten");
  await expect(
    page.getByRole("button", { name: "src/main.rs Modified" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Clear file filter" }).click();
  const oldLine = main.locator(
    '[data-column-number="4"][data-line-type="change-deletion"]',
  );
  const newLine = main.locator(
    '[data-column-number="4"][data-line-type="change-addition"]',
  );
  await oldLine.dragTo(newLine);
  await expect(main.getByText("Select one side")).toBeVisible();
  await expect(
    main.getByRole("button", { name: "Comment on file" }),
  ).toBeDisabled();
  await main.getByRole("button", { name: "Clear selection" }).click();
  await oldLine.click();
  await expect(main.getByText("Before L4")).toBeVisible();
  await main.getByRole("button", { name: "Clear selection" }).click();
  await main.locator('[data-column-number="5"]').dragTo(newLine);
  await expect(main.getByText("After L4–5")).toBeVisible();
  await page.getByRole("button", { name: "Comment on selection" }).click();
  await page
    .getByLabel("Review comment", { exact: true })
    .fill("Can we test the upper limit here?");
  await page.getByLabel("Block integration").check();
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(page.getByText("Blocks integration")).toBeVisible();
  await expect(
    page.getByText("Can we test the upper limit here?"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await page
    .getByLabel("Review comment", { exact: true })
    .fill("Added a regression test for the maximum value.");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(
    page.getByText("Added a regression test for the maximum value."),
  ).toBeVisible();
  await page.reload();
  await expect(overview).toContainText("Resolve 1 blocking comment");
  await overview
    .getByRole("button", { name: /src\/main.rs Blocking comment/ })
    .click();
  await expect(main.getByText("Can we test the upper limit here?")).toHaveCount(
    0,
  );
  const threadCount = main.getByRole("button", {
    name: "Open 1 thread on src/main.rs, blocks integration",
  });
  await expect(threadCount).toBeVisible();
  await threadCount.press("Enter");
  await expect(
    page.getByText("Can we test the upper limit here?"),
  ).toBeVisible();
  await page.getByRole("button", { name: /src\/main.rs · L4/ }).click();
  const discussionPanel = page.getByRole("complementary", {
    name: "Review discussion",
  });
  await expect(
    discussionPanel.getByRole("button", { name: "Show all discussions" }),
  ).toBeVisible();
  await expect(main.getByText("After L4–5")).toBeVisible();
  await expect(newLine).toBeInViewport();
  await expect(
    page.getByRole("button", { name: "Comment on selection" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Finish review" }).click();
  await expect(
    page.getByRole("dialog", { name: "Finish review" }),
  ).toBeVisible();
  await expect(page.getByText(/Resolve 1 blocking comment/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Approve", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Request changes", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Request changes" }),
  ).toBeVisible();
  const draft = page.getByRole("dialog", { name: "Request changes" });
  await draft.getByRole("textbox").fill("One more check");
  await draft.getByRole("button", { name: /Can we test/ }).click();
  await expect(draft.getByRole("textbox")).toHaveValue(
    "One more check\n\nsrc/main.rs · L4–5 — Can we test the upper limit here?",
  );
  await page.keyboard.press("Escape");
  await discussionPanel
    .getByRole("button", { name: "Resolve", exact: true })
    .click();
  const resolve = page.getByRole("button", { name: "Confirm resolution" });
  await expect(resolve).toBeDisabled();
  await page.getByLabel("Resolution reason").fill("Verified the upper limit.");
  await resolve.click();
  const blocker = page.getByRole("button", { name: /1 blocking comment/ });
  await expect(blocker).toHaveCount(0);
  await page.getByRole("button", { name: "Resolved 1" }).click();
  await expect(page.getByText("Verified the upper limit.")).toBeVisible();
  await page.getByRole("button", { name: "Reopen", exact: true }).click();
  await expect(blocker).toBeVisible();
  version = "b".repeat(64);
  await changeReviewSetting(page, "Refresh review");
  await expect(page.getByText("Earlier revision")).toBeVisible();
  await expect(blocker).toBeVisible();
  await expect(page.getByText("Blocks integration")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "View current diff" }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: /src\/main.rs · L4/ }),
  ).toBeDisabled();
  await discussionPanel
    .getByRole("button", { name: "View current diff" })
    .click();
  await expect(main).toBeInViewport();
  await expect(discussionPanel.getByText("Earlier revision")).toBeVisible();
  await page.getByRole("button", { name: "Finish review" }).click();
  await expect(
    page.getByRole("button", { name: "Approve", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Request changes", exact: true })
    .click();
  await expect(draft).toBeVisible();
  await expect(
    draft.getByRole("button", { name: /Earlier revision.*Can we test/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1000, height: 768 });

  await expect(page.getByLabel("Viewed README.md")).toBeChecked();
  files[2].fingerprint = "d".repeat(64);
  version = "c".repeat(64);
  await changeReviewSetting(page, "Refresh review");
  await expect(page.getByLabel("Viewed README.md")).not.toBeChecked();
  await expect(
    page.getByRole("complementary", { name: "Review discussion" }),
  ).toBeVisible();
  await page.setViewportSize({ width: 375, height: 760 });
  await expect(
    page.getByText("Can we test the upper limit here?"),
  ).toBeVisible();
  await page
    .getByRole("group", { name: "Review panels" })
    .getByRole("button", { name: "Files", exact: true })
    .click();
  await page.getByRole("button", { name: "Cargo.toml Modified" }).click();
  await expect(
    page
      .getByRole("article", { name: "Cargo.toml" })
      .getByRole("region", { name: "Git diff" }),
  ).toBeVisible();
  const cargo = page.getByRole("article", { name: "Cargo.toml" });
  await cargo
    .locator('[data-column-number="1"]')
    .dragTo(cargo.locator('[data-column-number="2"]'));
  await expect(cargo.getByText("After L1–2")).toBeVisible();
  await expect(
    cargo.getByRole("button", { name: "Comment on selection" }),
  ).toBeInViewport();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
  await openTaskDetails(page);
  await brief.getByRole("button", { name: "Ask the team" }).click();
  const question = page.getByLabel("Review comment", { exact: true });
  await expect(question).toHaveValue(/^Which checks did you run/);
  await expect(question).not.toHaveValue(/README.md|kitten.png/);
  await expect(question).not.toHaveValue(/main.rs/);
  await page.getByRole("button", { name: "Post question" }).click();
  await expect(page.getByText(/Which checks did you run/)).toBeVisible();
  await expect(page).toHaveURL(/view=review/);
  expect(fixture.item.state).toBe("awaiting_review");
  expect(
    fixture.posts.filter((post) => post.path.endsWith("/continue")),
  ).toHaveLength(0);
  expect(fixture.errors).toEqual([]);
});

test("Review keeps the file name and range on one row across panel widths", async ({
  page,
}) => {
  const fixture = await conversationFixture(page, "awaiting_review");
  Object.assign(fixture.item, { file_space: "worktree", kind: "desktop" });
  const path = "src/main.rs";
  const patch = `diff --git a/src/main.rs b/src/main.rs
--- a/src/main.rs
+++ b/src/main.rs
@@ -1 +1 @@
-first
+First
@@ -102,5 +102,5 @@
-one
-two
-three
-four
-five
+One
+Two
+Three
+Four
+Five
@@ -230 +230 @@
-last
+Last`;
  await page.route(
    "**/ui-api/projects/A/checkouts/work_one/repository",
    (route) =>
      route.fulfill({
        json: {
          review: {
            files: [{ path, status: "M" }],
            version: "a".repeat(64),
            uncommitted: true,
            patch: route.request().postDataJSON().review.path
              ? patch
              : undefined,
          },
        },
      }),
  );
  await page.setViewportSize({ width: 1290, height: 880 });
  await page.goto("/app/projects/A/work?work=work_one&view=review");
  await page.getByRole("button", { name: "Full diff" }).click();
  const file = page.getByRole("article", { name: path });
  const header = file.locator(".review-filename");
  const panel = page.getByRole("region", { name: "Changes", exact: true });
  await file.getByRole("button", { name: "Next hunk" }).click();
  await file.getByRole("button", { name: "Next hunk" }).click();
  await expect(header.getByText("2 / 3")).toBeVisible();
  const initialHeight = await header.evaluate((el) => el.clientHeight);
  await file
    .locator('[data-column-number="102"][data-line-type="change-deletion"]')
    .dragTo(
      file.locator(
        '[data-column-number="106"][data-line-type="change-deletion"]',
      ),
    );
  await expect(header.getByText("Before L102–106")).toBeVisible();
  await expect(header.getByRole("spinbutton")).toHaveCount(0);
  for (const width of [764, 690, 520, 360]) {
    // Exercise the diff container independently of the two resizable side panels.
    await panel.evaluate((el, w) => {
      el.style.maxWidth = w + "px";
      el.style.boxSizing = "content-box";
    }, width);
    expect(await header.evaluate((el) => el.clientHeight)).toBe(initialHeight);
    const parts = header.locator(".review-filename-text > span");
    expect(
      await parts.evaluateAll((nodes) =>
        nodes.every((el) => el.scrollWidth <= el.clientWidth),
      ),
    ).toBe(true);
    expect(
      await header.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await expect(
      header.getByRole("button", { name: "Comment on selection" }),
    ).toBeVisible();
  }
  expect(fixture.errors).toEqual([]);
});

test("binary review compares both revisions and only offers the original for deleted files", async ({
  page,
}) => {
  const fixture = await conversationFixture(page, "awaiting_review");
  Object.assign(fixture.item, { file_space: "worktree", kind: "desktop" });
  const version = "c".repeat(64);
  const files = [
    { path: "updated.bin", status: "M" },
    { path: "deleted.bin", status: "D" },
  ];
  await page.route("**/ui-api/projects/A/checkouts/work_one/discussion", (r) =>
    r.fulfill({ json: { items: [] } }),
  );
  await page.route(
    "**/ui-api/projects/A/checkouts/work_one/repository",
    (r) => {
      const {
        path,
        file_side: side,
        version: requested,
      } = r.request().postDataJSON().review;
      if (side) {
        expect(requested).toBe(version);
        if (path === "deleted.bin") expect(side).toBe("before");
        const content = Buffer.from([
          0,
          side === "before" ? 1 : 2,
          255,
        ]).toString("base64");
        return r.fulfill({
          json: { review: { version, file: { path, content } } },
        });
      }
      return r.fulfill({
        json: {
          review: {
            version,
            files,
            uncommitted: true,
            patch: path ? "Binary files differ" : undefined,
          },
        },
      });
    },
  );
  await page.goto("/app/projects/A/work?work=work_one&view=review");
  await page.getByRole("button", { name: "Full diff" }).click();
  const updated = page.getByRole("article", { name: "updated.bin" });
  await expect(updated.getByText("00 01 ff")).toBeVisible();
  await expect(updated.getByText("00 02 ff")).toBeVisible();
  await expect(updated.getByRole("link")).toHaveCount(2);
  const deleted = page.getByRole("article", { name: "deleted.bin" });
  await expect(deleted.getByText("00 01 ff")).toBeVisible();
  await expect(deleted.getByRole("link")).toHaveCount(1);
  expect(fixture.errors).toEqual([]);
});

test("resizes review discussion while preserving comment drafts", async ({
  page,
}) => {
  await conversationFixture(page, "awaiting_review");
  await page.route("**/ui-api/projects/A/checkouts/work_one/discussion", (r) =>
    r.fulfill({ json: { items: [] } }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/app/projects/A/work?work=work_one&view=review");
  const discussion = page.getByRole("button", { name: "Discussion 0" });
  await discussion.click();
  const grip = page.getByRole("separator", {
    name: "Resize review discussion",
  });
  const panel = page.getByRole("complementary", { name: "Review discussion" });
  const draft = panel.getByLabel("Review comment", { exact: true });
  await draft.fill("A few notes");
  const initial = await panel.evaluate((el) => el.clientWidth);
  await grip.hover();
  const pos = (await grip.boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(pos.x + pos.width / 2 - 96, pos.y + pos.height / 2, {
    steps: 4,
  });
  await page.mouse.up();
  await expect
    .poll(() => panel.evaluate((el) => el.clientWidth))
    .toBe(initial + 96);
  await expect(draft).toHaveValue("A few notes");
  await page.reload();
  await discussion.click();
  await expect
    .poll(() => panel.evaluate((el) => el.clientWidth))
    .toBe(initial + 96);
  await grip.press("Home");
  await expect(grip).toHaveAttribute("aria-valuenow", "300");
  await grip.press("ArrowLeft");
  await expect(grip).toHaveAttribute("aria-valuenow", "312");
  await grip.dblclick();
  await expect.poll(() => panel.evaluate((el) => el.clientWidth)).toBe(initial);
  await page.setViewportSize({ width: 375, height: 760 });
  await expect(grip).toBeHidden();
  await expect(panel).toBeVisible();
});

for (const width of [390, 1280]) {
  test(`imports a project snapshot at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await conversationFixture(page);
    const dataset = {
      dataset_id: "dataset_sales",
      name: "sales.csv",
      format: "csv",
      size_bytes: 12,
      sha256: "a".repeat(64),
    };
    let saved = false;
    await page.route("**/projects/A/analysis/**", (route) => {
      const req = route.request();
      const url = new URL(req.url());
      expect(url.searchParams.get("project_id")).toBe("A");
      if (url.pathname.endsWith("/sources"))
        return route.fulfill({
          json: {
            items: [
              { id: "sales", name: "Weekly sales", kind: "postgresql" },
              { id: "logs", name: "Events", kind: "elasticsearch" },
              { id: "archive", name: "Sales archive", kind: "s3" },
              { id: "warehouse", name: "Monthly totals", kind: "snowflake" },
            ],
          },
        });
      if (url.pathname.endsWith("/import")) {
        expect(req.postDataJSON()).toEqual({ source: "sales" });
        saved = true;
        return route.fulfill({ status: 201, json: dataset });
      }
      if (url.pathname.endsWith("/preview"))
        return route.fulfill({
          json: {
            columns: [{ name: "amount", type: "BIGINT" }],
            rows: [[12345]],
            has_more: false,
            truncated: false,
            sampled: false,
            next_cursor: null,
          },
        });
      return route.fulfill({ json: { items: saved ? [dataset] : [] } });
    });
    await page.goto("/app/projects/A/datasets");
    await page.getByRole("button", { name: "Add data" }).click();
    const services = page.getByRole("region", { name: "Data sources" });
    await services.getByRole("button", { name: /S3/ }).click();
    await page.getByRole("button", { name: /Sales archive/ }).click();
    await expect(page.getByText(/Up to 1 GiB per file/)).toBeVisible();
    await services.getByRole("button", { name: /Snowflake/ }).click();
    await page.getByRole("button", { name: /Monthly totals/ }).click();
    await expect(page.getByText(/Up to 10,000 rows/)).toBeVisible();
    await services.getByRole("button", { name: /PostgreSQL/ }).click();
    await page.getByRole("button", { name: /Weekly sales/ }).click();
    await expect(page.getByLabel("CSV or Parquet file")).toHaveCount(0);
    const button = page.getByRole("button", { name: "Import snapshot" });
    await button.press("Enter");
    await expect(page.getByRole("table")).toContainText("12345");
    await expect(
      page.getByRole("heading", { name: "sales.csv" }),
    ).toBeVisible();
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByRole("button", { name: "Copy dataset ID" }).press("Enter");
    await expect(
      page.getByRole("button", { name: "Dataset ID copied" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Back to datasets" }).click();
    await page.getByLabel("Search datasets").fill("unmatched");
    await expect(page.getByText("No matching datasets.")).toBeVisible();
    await page.getByRole("button", { name: "Clear search" }).click();
    await expect(
      page.getByRole("button", { name: /^sales.csv/ }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Add data", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Browse files" }),
    ).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
  });
}

for (const width of [390, 1280]) {
  test(`deletes a dataset and connection independently at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await conversationFixture(page);
    const source = {
      name: "Weather",
      id: "conn_weather",
      kind: "s3",
      personal: true,
    };
    const file = {
      name: "Daily.csv",
      dataset_id: "dataset_daily",
      format: "csv",
      size_bytes: 14,
    };
    let deleted = false,
      removed = false;
    await page.route("**/projects/A/analysis/**", (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.pathname.endsWith("/datasets/dataset_daily/delete")) {
        expect(req.method()).toBe("POST");
        deleted = true;
        return route.fulfill({ json: { deleted: true } });
      }
      if (url.pathname.endsWith("/sources/delete")) {
        expect(req.postDataJSON()).toEqual({ id: source.id });
        removed = true;
        return route.fulfill({ json: { deleted: true } });
      }
      if (url.pathname.endsWith("/sources"))
        return route.fulfill({
          json: {
            items: removed ? [] : [source],
            links: deleted ? {} : { dataset_daily: source.id },
          },
        });
      return route.fulfill({ json: { items: deleted ? [] : [file] } });
    });
    await page.goto("/app/projects/A/datasets");
    const trash = page.getByRole("button", {
      name: "Delete dataset Daily.csv",
    });
    await trash.press("Enter");
    const modal = page.getByRole("dialog");
    await modal.getByRole("button", { name: "Cancel" }).click();
    expect(deleted).toBe(false);
    await trash.click();
    await modal.getByRole("button", { name: "Delete dataset" }).click();
    await expect(
      page.getByText("No datasets in this project yet."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Add data" }).click();
    await expect(
      page.getByRole("button", { name: "Browse files" }),
    ).toBeVisible();
    expect(deleted).toBe(true);
    expect(removed).toBe(false);
    await page.getByRole("button", { name: /S3/ }).click();
    await page
      .getByRole("button", { name: "Delete connection Weather" })
      .press("Enter");
    await modal.getByRole("button", { name: "Delete connection" }).click();
    await expect(page.getByText("Connection deleted.")).toBeVisible();
    expect(removed).toBe(true);
  });
  test(`edits a linked S3 connection from a dataset at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await conversationFixture(page);
    const item = {
      id: "conn_weather",
      kind: "s3",
      personal: true,
      name: "Daily weather",
    };
    const settings = {
      bucket: "noaa-gsod-pds",
      region: "us-east-1",
      url: "",
      anonymous: true,
      path_style: false,
    };
    const file = {
      dataset_id: "dataset_weather",
      name: "Heathrow.csv",
      format: "csv",
      size_bytes: 100,
    };
    await page.route("**/projects/A/analysis/**", (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname.endsWith("/sources")) {
        if (url.searchParams.has("edit")) {
          expect(url.searchParams.get("edit")).toBe(item.id);
          return route.fulfill({ json: settings });
        }
        if (req.method() === "POST") {
          expect(req.postDataJSON()).toEqual({
            id: item.id,
            name: "Updated weather",
            kind: "s3",
            connection: { ...settings, bucket: "updated-bucket" },
          });
          item.name = "Updated weather";
          settings.bucket = "updated-bucket";
          return route.fulfill({ json: item });
        }
        return route.fulfill({
          json: { items: [item], links: { dataset_weather: item.id } },
        });
      }
      if (url.pathname.endsWith("/preview"))
        return route.fulfill({
          json: {
            columns: [{ name: "value", type: "BIGINT" }],
            rows: [[12]],
            has_more: false,
          },
        });
      return route.fulfill({
        json: {
          items: [
            file,
            { ...file, dataset_id: "dataset_other", name: "Upload.csv" },
          ],
        },
      });
    });
    await page.goto("/app/projects/A/datasets");
    const edit = page.getByRole("button", { name: /Edit S3 connection for/ });
    await expect(edit).toHaveCount(1);
    await edit.press("Enter");
    const dialog = page.getByRole("dialog");
    const bucket = dialog.getByLabel("Bucket", { exact: true });
    await expect(bucket).toHaveValue(settings.bucket);
    await expect(dialog.getByLabel("Region", { exact: true })).toHaveValue(
      "us-east-1",
    );
    await expect(
      dialog.getByRole("checkbox", { name: /Public bucket/ }),
    ).toBeChecked();
    await expect(dialog.getByLabel("Secret access key")).toHaveCount(0);
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBeTruthy();
    await bucket.fill("updated-bucket");
    await dialog.getByLabel("Connection name").fill("Updated weather");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: /^Heathrow.csv/ }).click();
    await page.getByRole("button", { name: "Edit S3 connection" }).click();
    await expect(bucket).toHaveValue("updated-bucket");
    await dialog.getByRole("button", { name: "Cancel" }).click();
  });

  test(`saves public S3 without credentials at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await conversationFixture(page);
    const item = {
      id: "conn_public",
      kind: "s3",
      name: "Weather",
      personal: true,
    };
    let saved = false;
    let added = false;
    const bucket = {
      bucket: "noaa-goes19",
      region: "us-east-1",
      url: "",
      path_style: false,
    };
    const dataset = {
      name: "s3://noaa-goes19",
      dataset_id: "dataset_goes",
      format: "s3",
      s3: bucket,
      size_bytes: 0,
      sha256: "",
    };
    await page.route("**/projects/A/analysis/**", (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.searchParams.has("edit"))
        return route.fulfill({ json: { ...bucket, anonymous: true } });
      if (url.pathname.endsWith("/import")) {
        expect(req.postDataJSON()).toEqual({ source: item.id, bucket });
        added = true;
        return route.fulfill({ status: 201, json: dataset });
      }
      if (url.pathname.endsWith("/datasets"))
        return route.fulfill({ json: { items: added ? [dataset] : [] } });
      if (url.pathname.endsWith("/preview"))
        throw new Error("Bucket preview should not query rows");
      if (url.pathname.endsWith("/sources")) {
        if (req.method() === "GET")
          return route.fulfill({ json: { items: saved ? [item] : [] } });
        expect(req.postDataJSON().connection).toEqual({
          bucket: "noaa-goes19",
          region: "us-east-1",
          anonymous: true,
          path_style: false,
          url: "",
        });
        saved = true;
        return route.fulfill({ status: 201, json: item });
      }
      return route.fulfill({ json: { items: [] } });
    });
    await page.goto("/app/projects/A/datasets");
    await page.getByRole("button", { name: "Add data" }).click();
    await page.getByRole("button", { name: /S3/ }).click();
    await page.getByLabel("Secret access key").fill("discard");
    await page.getByRole("checkbox", { name: /Public bucket/ }).click();
    await expect(page.getByLabel("Secret access key")).toHaveCount(0);
    await page.getByLabel("Connection name").fill("Weather");
    await page.getByLabel("Bucket", { exact: true }).fill("noaa-goes19");
    await page.getByLabel("Region", { exact: true }).fill("us-east-1");
    await page.getByRole("button", { name: "Save connection" }).click();
    const useBucket = page.getByRole("button", { name: "Use bucket" });
    await expect(useBucket).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByLabel("Object key")).toHaveCount(0);
    const panel = page.getByRole("region", { name: "Project datasets" });
    expect(
      await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBeTruthy();
    await page.getByRole("button", { name: "Query in place" }).press("Enter");
    await page.getByLabel("Object key").fill("ABI-L2-ACMF/2026/003/02/*.nc");
    await expect(
      page.getByRole("button", { name: "Run query" }),
    ).toBeDisabled();
    await expect(page.getByRole("alert")).toContainText("without wildcards");
    await useBucket.press("Enter");
    await page.getByRole("button", { name: "Add bucket" }).press("Enter");
    await expect(
      page.getByRole("region", { name: "Bucket details" }),
    ).toContainText("us-east-1");
    await expect(
      page.getByRole("heading", { name: dataset.name }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Back to datasets" }).click();
    await expect(
      page.getByRole("button", { name: /^s3:\/\/noaa-goes19/ }),
    ).toContainText("Live");
  });

  test(`finds and adds multiple PostgreSQL connections at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await conversationFixture(page);
    const postgres = { kind: "postgresql", personal: true };
    const items = [
      ...Array.from({ length: 24 }, (_, i) => ({
        ...postgres,
        id: `conn_branch_${i}`,
        name: `Branch ${i}`,
      })),
      { ...postgres, id: "conn_deadbeef", name: "Reports" },
      { ...postgres, id: "conn_abcd1234", name: "Reports" },
      { id: "archive", kind: "s3", name: "Other archive", personal: true },
    ];
    await page.route("**/projects/A/analysis/**", (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (path.endsWith("/sources")) {
        if (req.method() === "GET") return route.fulfill({ json: { items } });
        expect(req.postDataJSON().id).toBeUndefined();
        const saved = {
          ...postgres,
          id: "conn_new",
          name: req.postDataJSON().name,
        };
        items.push(saved);
        return route.fulfill({ status: 201, json: saved });
      }
      if (path.endsWith("/import")) {
        expect(req.postDataJSON()).toEqual({
          source: "conn_deadbeef",
          target: { sql: "select 42" },
        });
        return route.fulfill({
          status: 422,
          json: { code: "DATA_SOURCE_EMPTY" },
        });
      }
      return route.fulfill({ json: { items: [] } });
    });
    await page.goto("/app/projects/A/datasets");
    await page.getByRole("button", { name: "Add data" }).click();
    const services = page.getByRole("region", { name: "Data sources" });
    const provider = services.getByRole("button", { name: /PostgreSQL/ });
    await expect(provider).toContainText("26");
    await provider.press("Enter");
    const list = page.getByRole("region", { name: "Saved connections" });
    const rows = list.getByRole("listitem");
    await expect(rows).toHaveCount(26);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    const search = list.getByRole("searchbox");
    await search.fill("report");
    await expect(rows).toHaveCount(2);
    await list.getByRole("button", { name: /^Reports · deadbeef/ }).click();
    await page.getByLabel("SQL query").fill("select 42");
    await page.getByRole("button", { name: "Import snapshot" }).click();
    await expect(page.getByText(/The source returned no data/)).toBeVisible();
    const back = page.getByRole("button", { name: "PostgreSQL connections" });
    await back.click();
    await expect(search).toHaveValue("report");
    await list.getByRole("button", { name: "Add connection" }).click();
    await expect(page.getByLabel("Connection name")).toHaveValue("");
    await expect(page.getByLabel("Connection string")).toHaveValue("");
    await page.getByLabel("Connection name").fill("Finance");
    await page
      .getByLabel("Connection string")
      .fill("postgresql://reader:temporary@reports.example.org/db");
    await page.getByRole("button", { name: "Save connection" }).click();
    await expect(page.getByRole("heading", { name: "Finance" })).toBeVisible();
    await back.click();
    await expect(rows).toHaveCount(27);
    await expect(list.getByText(/Reports · deadbeef/)).toHaveCount(1);
    await search.fill("reports");
    await services.getByRole("button", { name: /S3/ }).click();
    await expect(search).toHaveValue("");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Other archive");
  });

  test(`manages a private data connection at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await conversationFixture(page);
    const item = {
      name: "Reports",
      kind: "postgresql",
      id: "conn_reports",
      personal: true,
    };
    const secret = "postgresql://reader:fake-password@db.example.org/sales";
    let saved = false;
    await page.route("**/projects/A/analysis/**", (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      expect(req.url()).not.toContain("fake-password");
      if (path.endsWith("/sources/delete")) {
        expect(req.postDataJSON()).toEqual({ id: item.id });
        saved = false;
        return route.fulfill({ json: { deleted: true } });
      }
      if (path.endsWith("/sources")) {
        if (req.method() === "GET")
          return route.fulfill({ json: { items: saved ? [item] : [] } });
        expect(req.postDataJSON()).toEqual({
          name: "Reports",
          kind: "postgresql",
          connection: { url: secret },
        });
        saved = true;
        return route.fulfill({ status: 201, json: item });
      }
      if (path.endsWith("/import")) {
        expect(req.postDataJSON()).toEqual({
          source: item.id,
          target: { sql: "select 42" },
        });
        return route.fulfill({
          status: 422,
          json: { code: "DATA_SOURCE_EMPTY" },
        });
      }
      return route.fulfill({ json: { items: [] } });
    });
    await page.goto("/app/projects/A/datasets");
    await page.getByRole("button", { name: "Add data" }).click();
    const dialog = page.getByRole("dialog");
    const panel = page.getByRole("region", { name: "Project datasets" });
    await expect(
      panel.getByRole("button", { name: "Browse files" }),
    ).toBeVisible();

    for (const [service, label] of [
      ["S3", "Secret access key"],
      ["Snowflake", "Bearer token"],
      ["Elasticsearch", "Encoded API key"],
      ["PostgreSQL", "Connection string"],
    ]) {
      await panel
        .getByRole("button", { name: new RegExp(service) })
        .press("Enter");
      await expect(panel.getByLabel(label)).toHaveAttribute("type", "password");
      expect(
        await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      ).toBeTruthy();
    }

    await panel.getByLabel("Connection name").fill("Reports");
    await panel.getByLabel("Connection string").fill(secret);
    await panel.getByRole("button", { name: "Save connection" }).click();
    await page.getByLabel("SQL query").fill("select 42");
    await page.getByRole("button", { name: "Import snapshot" }).click();
    await expect(page.getByText(/The source returned no data/)).toBeVisible();
    expect(
      await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
    ).not.toContain("fake-password");
    await page
      .getByRole("button", { name: "Replace connection Reports" })
      .press("Enter");
    await expect(dialog.getByLabel("Connection string")).toHaveValue("");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await page
      .getByRole("button", { name: "Delete connection Reports" })
      .press("Enter");
    await dialog.getByRole("button", { name: "Delete connection" }).click();
    await expect(
      page.getByRole("button", { name: "Browse files" }),
    ).toBeVisible();
    expect(saved).toBe(false);
  });
}

for (const format of ["csv", "parquet"])
  test(
    "queries S3 " + format + " in place with DuckDB",
    async ({ page }, info) => {
      await page.setViewportSize({
        width: format === "csv" ? 390 : 1280,
        height: 870,
      });
      await conversationFixture(page);
      const data =
        format === "csv"
          ? Buffer.from("city,temperature\nLondon,11\nOxford,13\n")
          : await readFile("tests/fixtures/weather.parquet");
      // A sparse 1 TiB object. The row group stays at the start and the Parquet
      // footer moves to the end, requiring real random access in the browser.
      const size = format === "csv" ? data.length : 2 ** 40;
      const footer =
        format === "csv" ? 0 : data.readUInt32LE(data.length - 8) + 8;
      const source = "conn_public";
      const key = "exports/weather." + format;
      const etag = '"version"';
      let read = 0;
      let saved: string | undefined;
      const dataset = {
        dataset_id: "dataset_weather",
        name: "query-result.csv",
        format: "csv",
        size_bytes: 40,
        sha256: "a".repeat(64),
      };
      const requests: string[] = [];
      await page.route("**/projects/A/analysis/**", async (route) => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        if (path.endsWith("/sources"))
          return route.fulfill({
            json: {
              items: [
                {
                  id: source,
                  name: "Weather archive",
                  kind: "s3",
                  personal: true,
                },
              ],
            },
          });
        if (req.method() === "POST") requests.push(path.split("/").at(-1)!);
        if (path.endsWith("/datasets/upload")) {
          saved = req.postData() ?? undefined;
          return route.fulfill({ status: 201, json: dataset });
        }
        if (path.endsWith("/preview"))
          return route.fulfill({
            json: {
              columns: [{ name: "city", type: "VARCHAR" }],
              rows: [["London"]],
              has_more: false,
            },
          });
        if (path.endsWith("/datasets"))
          return route.fulfill({ json: { items: saved ? [dataset] : [] } });
        if (!path.endsWith("/s3-read"))
          return route.fulfill({ json: { items: [] } });
        const body = req.postDataJSON();
        expect(req.headers()["x-workbench-request"]).toBe("1");
        expect(body).toMatchObject({ source, key });
        expect(body.sql).toBeUndefined();
        if (!body.length)
          return route.fulfill({ json: { size, etag, format } });
        expect(body).toMatchObject({ etag, size });
        const { offset, length } = body;
        read += length;
        expect(length).toBeLessThanOrEqual(8 << 20);
        const bytes = Buffer.alloc(length);
        data.copy(
          bytes,
          0,
          Math.min(offset, data.length),
          data.length - footer,
        );
        if (footer && offset + length > size - footer) {
          data.copy(
            bytes,
            Math.max(0, size - footer - offset),
            data.length - Math.min(footer, size - offset),
          );
        }
        return route.fulfill({
          body: bytes,
          contentType: "application/octet-stream",
        });
      });
      await page.goto("/app/projects/A/datasets");
      await page.getByRole("button", { name: "Add data" }).click();
      await page.getByRole("button", { name: /S3/ }).click();
      await page.getByRole("button", { name: /^Weather archive/ }).click();
      await page.getByLabel("Object key").fill(key);
      await page.getByRole("button", { name: "Query in place" }).press("Enter");
      await page
        .getByLabel("DuckDB SQL")
        .fill("SELECT city, temperature FROM source WHERE temperature < 12");
      await page.getByRole("button", { name: "Run query" }).press("Enter");
      const table = page.getByRole("table", { name: "Query results" });
      await expect(table.or(page.getByRole("alert")).first()).toBeVisible({
        timeout: 15000,
      });
      if (!(await table.isVisible()))
        throw new Error(await page.getByRole("alert").first().innerText());
      await expect(table).toContainText("London");
      await expect(table).not.toContainText("Oxford");
      await expect(
        page.getByRole("button", { name: "Save 1 row as dataset" }),
      ).toBeVisible();
      if (process.env.BUILD_SCREENSHOTS)
        await page.screenshot({
          path: info.outputPath("query.png"),
          fullPage: true,
        });
      expect(read).toBeGreaterThan(0);
      expect(read).toBeLessThan(4 << 20);
      expect([...new Set(requests)]).toEqual(["s3-read"]);
      if (format === "parquet") {
        await page
          .getByRole("button", { name: "Save 1 row as dataset" })
          .click();
        await expect(
          page.getByRole("heading", { name: dataset.name }),
        ).toBeVisible();
        expect(saved).toContain("London");
        expect(saved).not.toContain("Oxford");
      } else {
        await page
          .getByLabel("DuckDB SQL")
          .fill("SELECT missing_field FROM source");
        await page.getByRole("button", { name: "Run query" }).click();
        await expect(page.getByRole("alert")).toContainText("missing_field", {
          timeout: 10000,
        });
        await page
          .getByLabel("DuckDB SQL")
          .fill("SELECT * FROM read_csv('other.csv')");
        await expect(table).toHaveCount(0);
        await page.getByRole("button", { name: "Run query" }).click();
        await expect(page.getByRole("alert")).toContainText(
          /access|permission|disabled/i,
          { timeout: 10000 },
        );
        await page
          .getByLabel("DuckDB SQL")
          .fill("SELECT * FROM source; DROP VIEW source");
        await page.getByRole("button", { name: "Run query" }).click();
        await expect(page.getByRole("alert")).toContainText("single SELECT");
        await page.getByLabel("DuckDB SQL").fill("SELECT * FROM source");
        await page.getByRole("button", { name: "Run query" }).click();
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(
          page.getByRole("button", { name: "Run query" }),
        ).toBeEnabled();
        expect(saved).toBeUndefined();
      }
    },
  );

test("raster zoom, pixel values and timestamp gaps work at desktop and phone widths", async ({
  playwright,
  baseURL,
}, testInfo) => {
  const browser = await playwright.chromium.launch({
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  });
  try {
    const page = await browser.newPage({ baseURL });
    const f = await conversationFixture(page, "awaiting_review");
    f.state.reply = "```harbormaster-visualization\nband\n```";
    await page.route("https://tiles.openfreemap.org/**", (r) => r.abort());
    let zoomed = false;
    await page.route(
      "**/workspaces/ws_one/analysis/artifacts/band**",
      (route) => {
        if (!new URL(route.request().url()).pathname.endsWith("/data"))
          return route.fulfill({
            json: {
              schema_version: "1.0",
              artifact_id: "band",
              type: "geo",
              title: "Cloud temperature",
              data: { source_type: "query_result", reference: "result_data" },
              timeline: {
                field: "stamp",
                frames: ["2026-01-01T00:00:00Z", "2026-01-01T00:03:00Z"],
                cadence_seconds: 60,
              },
              visualization: {
                geometry: "raster",
                coordinate_system: { type: "geographic", crs: "EPSG:4326" },
                view: { mode: "map" },
                encoding: { x: "col", y: "row", value: "Temperature" },
                width: 5424,
                height: 5424,
                bounds: [-100, 20, -70, 45],
                domain: [200, 300],
                colors: ["#263366", "#008c8c", "#ffcc62"],
                unit: "K",
              },
            },
          });
        const { window, frame } = route.request().postDataJSON();
        const pixel = window?.width === 1 && window?.height === 1;
        if (window && !pixel && (window.width < 5424 || window.height < 5424))
          zoomed = true;
        const size = pixel ? 1 : 384;
        const values = Buffer.alloc(size * size * 4);
        for (let i = 0; i < size * size; i++)
          values.writeFloatLE(
            pixel
              ? window.x === 0 && window.y === 0
                ? NaN
                : 254.5 + frame
              : i % size < size / 4
                ? NaN
                : 200 + (100 * (i % size)) / size + frame,
            i * 4,
          );
        return route.fulfill({
          json: {
            columns: [],
            rows: [],
            next_cursor: null,
            has_more: false,
            sampled: false,
            truncated: false,
            raster: {
              width: size,
              height: size,
              float32_le: values.toString("base64"),
            },
          },
        });
      },
    );
    await page.goto("/app/projects/A/work?work=work_one");
    const region = page.getByRole("region", { name: "Cloud temperature" });
    const canvas = region.locator(".maplibregl-canvas");
    const inspect = region.getByRole("button", {
      name: "Inspect",
      exact: true,
    });
    await expect(inspect).toBeEnabled();
    const column = region.getByLabel("Column", { exact: true });
    const row = region.getByLabel("Row", { exact: true });
    const play = region.getByRole("button", { name: "Play observations" });
    const time = region.getByRole("combobox", { name: "Observation time" });
    await expectAlignedControls(column, row, inspect);
    await expectAlignedControls(play, time);
    await canvas.click();
    await expect(region.locator("output")).toHaveText("254.5 K");
    await region.getByRole("button", { name: "Zoom in" }).click();
    await expect.poll(() => zoomed).toBe(true);
    const node = await canvas.elementHandle();
    await play.press("Enter");
    await expect(region.locator("output")).toHaveText("255.5 K");
    await expect(region.getByText(/Gap since previous/)).toBeVisible();
    expect(await node!.evaluate((el) => el.isConnected)).toBe(true);
    await region.screenshot({ path: testInfo.outputPath("raster.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await expectAlignedControls(column, row, inspect);
    await region.getByRole("button", { name: "Previous frame" }).press("Enter");
    await expect(time).toHaveValue("0");
    await expect(region.locator("output")).toHaveText("254.5 K");
    await region.getByRole("button", { name: "Next frame" }).press("Enter");
    await expect(time).toHaveValue("1");
    await expect(region.locator("output")).toHaveText("255.5 K");
    await column.fill("0");
    await row.fill("0");
    await inspect.press("Enter");
    await expect(region.locator("output")).toHaveText("No data");
    expect(
      await region.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await region.screenshot({ path: testInfo.outputPath("mobile.png") });
    expect(f.errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test("linked plots open one at a time and preserve selection across charts and maps", async ({
  playwright,
  baseURL,
}, testInfo) => {
  const browser = await playwright.chromium.launch({
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  });
  try {
    const page = await browser.newPage({
      baseURL,
      viewport: { width: 1800, height: 1000 },
    });
    const f = await conversationFixture(page, "awaiting_review");
    f.item.kind = "data-science";
    f.state.reply = "```harbormaster-visualization\nscatter\n```";
    await page.route("https://tiles.openfreemap.org/**", (r) => r.abort());
    const axis = (field: string) => ({ field, type: "quantitative" });
    const link = (peer: string) => ({ peer, group: "lightning", id: "flash" });
    const specs: Record<string, Record<string, unknown>> = {
      scatter: {
        title: "Flash energy",
        type: "chart",
        link: link("map"),
        visualization: {
          chart_type: "scatter",
          encoding: { x: axis("x"), y: axis("y"), tooltip: ["flash"] },
        },
      },
      map: {
        title: "Flash locations",
        type: "geo",
        link: link("scatter"),
        hierarchy: {
          id: "flash",
          levels: [
            {
              label: "Groups",
              artifact_id: "groups",
              parent: "flash",
              id: "group_id",
              x: "x",
              y: "y",
            },
            {
              label: "Events",
              artifact_id: "events",
              parent: "group_id",
              id: "event_id",
              x: "x",
              y: "y",
            },
          ],
        },
        visualization: {
          geometry: "point",
          coordinate_system: { type: "geographic", crs: "EPSG:4326" },
          view: { mode: "map" },
          encoding: { x: "x", y: "y" },
        },
      },
      energy: {
        title: "Energy distribution",
        type: "chart",
        visualization: {
          chart_type: "histogram",
          bins: 2,
          encoding: { x: axis("energy") },
        },
      },
      groups: {
        title: "Groups",
        type: "table",
        visualization: { filterable: true },
      },
      events: {
        title: "Events",
        type: "table",
        visualization: { filterable: true },
      },
    };
    await page.route(
      "**/workspaces/ws_one/analysis/artifacts?project_id=A",
      (r) =>
        r.fulfill({
          json: {
            items: Object.entries(specs).map(
              ([artifact_id, { title, type }]) => ({
                artifact_id,
                title,
                type,
              }),
            ),
          },
        }),
    );
    const requested = new Set<string>();
    let bins = 0;
    await page.route("**/workspaces/ws_one/analysis/artifacts/**", (r) => {
      const path = new URL(r.request().url()).pathname.split("/");
      const data = path.at(-1) === "data",
        id = path.at(data ? -2 : -1)!;
      requested.add(id);
      if (!data)
        return r.fulfill({
          json: {
            ...specs[id],
            artifact_id: id,
            schema_version: "1.0",
            data: { source_type: "query_result", reference: "obs" },
          },
        });
      const body = r.request().postDataJSON();
      const send = (names: string[], rows: unknown[][], excluded = 0) =>
        r.fulfill({
          json: {
            columns: names.map((name) => ({ name, type: "DOUBLE" })),
            rows,
            total: rows.length,
            excluded,
            next_cursor: null,
            has_more: false,
            sampled: false,
            truncated: false,
          },
        });
      if (id === "energy") {
        bins = body.bins;
        return send(
          ["lower", "upper", "count"],
          Array.from({ length: bins }, (_, i) => [
            i,
            i + 1,
            i ? 0 : body.log_bins ? 36 : 37,
          ]),
          body.log_bins ? 1 : 0,
        );
      }
      if (id === "groups" || id === "events") {
        const group = id === "groups";
        expect(body.filters).toEqual([
          {
            field: group ? "flash" : "group_id",
            op: "eq",
            value: group ? "b" : "g1",
          },
        ]);
        expect(body.include_total).toBe(true);
        return send(
          ["x", "y", "flash", "group_id", "event_id"],
          [[2, 2, "b", "g1", "e1"]],
        );
      }
      const rows = [
        [1, 1, "a"],
        [2, 2, "b"],
        [3, 3, "c"],
      ];
      return send(["x", "y", "flash"], id === "map" ? rows.reverse() : rows);
    });
    await page.goto("/app/projects/A/work?work=work_one&view=workspace");
    const list = page.getByRole("list", { name: "Visualization list" });
    const openMap = list.getByRole("button", {
      name: "Flash locations",
      exact: true,
    });
    const openScatter = list.getByRole("button", {
      name: "Flash energy",
      exact: true,
    });
    const scatter = page.getByRole("region", {
      name: "Flash energy",
      exact: true,
    });
    const map = page.getByRole("region", {
      name: "Flash locations",
      exact: true,
    });
    const visiblePlots = page.locator(
      ".analysis-result [data-analysis-plot]:visible",
    );
    const plot = scatter.locator("[data-analysis-plot]");
    await expect(plot).toBeVisible();
    await expect(map).toHaveCount(0);
    await expect(scatter.getByText("0 selected")).toHaveCount(0);
    expect(requested.has("map")).toBe(false);
    await scatter.getByLabel("Select flash").selectOption("b");
    await expect(scatter.getByText("1 selected")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("scatter.png") });
    await openMap.press("Enter");
    await expect(map.locator(".maplibregl-canvas")).toBeVisible();
    await expect(scatter).toHaveCount(0);
    await expect(map.getByText("1 selected")).toBeVisible();
    await expect(map.getByRole("combobox")).toHaveCount(1);
    await map.getByRole("button", { name: "Clear selection" }).click();
    await expect(map.getByText(/\d+ selected/)).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("map.png") });
    await openScatter.click();
    await expect(scatter.getByLabel("Select flash")).toHaveValue("");
    await scatter.getByLabel("Select area").click();
    await plot.scrollIntoViewIfNeeded();
    const box = (await plot.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.29, box.y + box.height * 0.22);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.8, {
      steps: 10,
    });
    await page.mouse.up();
    await expect(scatter.getByText(/[1-3] selected/)).toBeVisible();
    await openMap.click();
    await expect(map.getByText(/[1-3] selected/)).toBeVisible();
    await map.getByLabel("Explore flash").selectOption({ label: "b" });
    await expect(map.getByText("1 Groups")).toBeVisible();
    await map.getByLabel("Explore group_id").selectOption({ label: "g1" });
    await expect(map.getByText("1 Events")).toBeVisible();
    await expect(visiblePlots).toHaveCount(1);
    await map
      .getByRole("region", { name: "Events" })
      .getByRole("button", { name: "Back" })
      .click();
    await expect(map.getByText("1 Groups")).toBeVisible();
    await expect(visiblePlots).toHaveCount(1);
    await map.getByRole("button", { name: "Back" }).click();
    await expect(map.getByLabel("Explore flash")).toBeFocused();
    await page.setViewportSize({ width: 390, height: 844 });
    await map.locator("[data-analysis-plot]").scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("phone-map.png") });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);
    await openScatter.click();
    await expect(scatter.getByLabel("Select flash")).toHaveValue("b");
    await expect(visiblePlots).toHaveCount(1);
    await plot.scrollIntoViewIfNeeded();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);
    await page.screenshot({ path: testInfo.outputPath("phone.png") });
    await page
      .getByRole("button", { name: "Energy distribution", exact: true })
      .click();
    const hist = page.getByRole("region", { name: "Energy distribution" });
    await hist.getByRole("spinbutton", { name: "Bins" }).fill("8");
    await hist.getByRole("button", { name: "Apply" }).click();
    await expect.poll(() => bins).toBe(8);
    await hist.getByLabel("Log bins").click();
    await expect(hist.getByText("36 observations · 1 excluded")).toBeVisible();
    await expect(hist.locator("svg").first()).toBeVisible();
    expect(f.errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test("a desktop conversation link shows recent turns and follows another client", async ({
  page,
}) => {
  const f = await conversationFixture(page, "awaiting_review");
  Object.assign(f.item, { kind: "software", chat_access: "owner" });
  for (let i = 2; i <= 5; i++) {
    f.addRun("attempt_" + (i - 1), "Desktop turn " + i);
    f.finish();
  }
  await page.goto("/app/projects/A/work?work=work_one&view=conversation");
  const turn = (i: number) =>
    page.getByText("Desktop turn " + i, { exact: true });
  await expect(turn(2)).toBeVisible();
  await expect(turn(5)).toBeVisible();
  await expect(page.locator(".conversation-run")).toHaveCount(4);
  f.addRun("attempt_5", "Desktop turn 6");
  f.finish();
  await expect(turn(6)).toBeVisible({ timeout: 10000 });
  await expect(turn(2)).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 800 });
  await page
    .getByRole("button", { name: "Show earlier conversation" })
    .press("Enter");
  await expect(turn(2)).toBeVisible();
  await page.getByRole("button", { name: "Hide earlier conversation" }).click();
  await expect(turn(2)).toHaveCount(0);
  await expect(turn(6)).toBeVisible();
  expect(f.posts).toEqual([]);
  expect(f.errors).toEqual([]);
});

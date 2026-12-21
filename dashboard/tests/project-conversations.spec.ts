import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

async function project(page: Page, admin = false, hub = false) {
  const posts: string[] = [];
  let roomRevision = 1;
  const privateRequests: string[] = [];
  const audits: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const pins = new Set<string>();
  const now = "2026-12-02T14:00:00Z";
  const workers = ["Payments", "Orders", "Identity", "Inventory"].map(
    (name, i) => ({
      id: "ws_" + i,
      name,
      project_id: "A",
      state: "RUNNING",
    }),
  );
  const tasks = [
    "Review retry policy",
    "Review retry policy",
    "Fix invoice sort",
    "Outbox migration",
    "Someone else's work",
    ...(hub
      ? [
          "Check account eligibility",
          "Hold inventory",
          "Update payment contract",
          "Rebuild customer search",
        ]
      : []),
  ].map((title, i) => {
    const shared = i === 4 || i === 6 || i >= 7;
    const item = {
      id: "work_" + i,
      project_id: "A",
      workspace_id: "ws_" + [0, 1, 0, 1, 0, 2, 3, 0, 3][i],
      controller_id: shared ? "eli" : "maya",
      reviewer_id: i === 7 ? "maya" : undefined,
      chat_access: shared ? "outputs" : "owner",
      kind: "software",
      specification_path: shared ? "" : "work-requests/" + i + ".md",
      specification_digest: String(i).repeat(64),
      state: [
        "running",
        "awaiting_review",
        "completed",
        "failed",
        "in_progress",
        "running",
        "running",
        "awaiting_review",
        "running",
      ][i],
      latest_attempt_id: "attempt_" + i,
      updated_at: now,
      created_at: now,
      provider: i === 1 ? "claude" : "codex",
      model: i === 1 ? "Sonnet" : "GPT",
      file_space: "worktree",
    };
    return {
      id: item.id,
      project_id: "A",
      title,
      number: 41 + i,
      work: item,
      revision: 1,
      stage: "running",
    };
  });
  const feature = {
    id: "checkout",
    project_id: "A",
    title: "Guest checkout",
    owner: "maya",
    reviewer: "eli",
    stage: "building",
    risk: "shared",
    work_ids: ["work_0", "work_3", "work_5", "work_6"],
    services: ["Payments", "Orders", "Identity", "Inventory"],
    test_services: [],
    contracts: ["OrderPlaced"],
    brief: 1,
    revision: 3,
    updated_at: now,
    history: [],
    example: "Place an order without signing in",
  };
  const features = hub
    ? [
        feature,
        {
          ...feature,
          id: "retry",
          title: "Retry a declined payment",
          owner: "eli",
          reviewer: "maya",
          stage: "testing",
          services: ["Payments"],
          work_ids: ["work_1"],
          snapshot: {
            number: 1,
            brief: 1,
            versions: { work_1: "v1" },
            attempts: { work_1: "attempt_1" },
            repositories: [],
            test_plan: "Retry once",
          },
        },
        {
          ...feature,
          id: "other",
          owner: "eli",
          reviewer: "sam",
          title: "Customer segments",
          work_ids: ["work_8"],
        },
      ]
    : [];
  const design: {
    id: string;
    title: string;
    archived?: boolean;
    feature_id?: string;
  }[] = [
    { id: "", title: "Main conversation" },
    { id: "design_1", title: "Order retries" },
    { id: "design_archived", title: "Older idea", archived: true },
  ];
  await page.route("**/auth/session", (r) =>
    r.fulfill({
      json: {
        status: "authenticated",
        user: { id: "maya", email: "maya@example.org", name: "Maya" },
      },
    }),
  );
  await page.route("**/dashboard-api/**", (r) => r.fulfill({ json: {} }));
  await page.route("**/ui-api/**", (r) => {
    const req = r.request(),
      url = new URL(req.url()),
      path = url.pathname;
    const send = (json: unknown) => r.fulfill({ json });
    if (req.method() !== "GET") posts.push(path);
    if (url.searchParams.has("audit") || path.endsWith("/audit-history"))
      audits.push(path);
    if (
      /\/work_[4678]\/(instruction|attempts|history)/.test(path) ||
      path.includes("/history") ||
      path.includes("/models") ||
      path.includes("/start")
    )
      privateRequests.push(path);
    if (path === "/ui-api/projects")
      return send({ items: [{ id: "A", name: "Shop" }] });
    if (path.endsWith("/members"))
      return send({
        user_id: "maya",
        can_manage: admin,
        items: [
          {
            user_id: "maya",
            email: "maya@example.org",
            role: admin ? "admin" : "member",
            status: "active",
          },
          {
            user_id: "eli",
            email: "eli@example.org",
            status: "active",
            role: "member",
          },
        ],
      });
    if (path.endsWith("/audit-history"))
      return send({
        project_id: "A",
        items: [],
        workers: [{ id: "hidden", name: "Reconciliation", owner_id: "eli" }],
        next_before: 0,
      });
    if (path.endsWith("/workspaces")) return send({ items: workers });
    if (path.endsWith("/work-items"))
      return url.searchParams.get("after") === "work_1"
        ? send({ items: tasks.slice(2).map((t) => t.work) })
        : send({ items: tasks.slice(0, 2).map((t) => t.work), next: "work_1" });
    if (path.endsWith("/features")) return send({ items: features });
    if (path.endsWith("/board")) return send({ items: tasks });
    if (path.endsWith("/conversation-preferences")) {
      if (req.method() === "POST") {
        const input = req.postDataJSON();
        if (input.pinned) pins.add(input.key);
        else pins.delete(input.key);
      }
      return send({ pins: [...pins] });
    }
    if (path.endsWith("/design-room/thread-state")) {
      const { id, state, revision } = req.postDataJSON();
      if (revision !== roomRevision)
        return r.fulfill({
          status: 409,
          json: { error: "DESIGN_ROOM_CHANGED" },
        });
      design.find((t) => t.id === id)!.archived = state === "archived";
      return send({ revision: ++roomRevision });
    }
    if (path.endsWith("/design-room/threads")) {
      if (req.method() === "POST") {
        const { feature_id } = req.postDataJSON();
        if (feature_id) {
          const saved = design.find((t) => t.feature_id === feature_id);
          if (saved) return send(saved);
          const created = {
            id: "feature_chat",
            title: features.find((f) => f.id === feature_id)!.title,
            feature_id,
          };
          design.push(created);
          return send(created);
        }
        const created = { id: "new_thread", title: "New thread" };
        design.push(created);
        return send(created);
      }
      return send({
        items:
          url.searchParams.get("audit") === "1"
            ? [{ id: "private", title: "Customer migration", owner_id: "eli" }]
            : design,
      });
    }
    if (
      path.endsWith("/design-room/discussion") &&
      admin &&
      url.searchParams.get("audit") === "1" &&
      url.searchParams.get("thread") === "private" &&
      url.searchParams.has("before")
    )
      return send([
        {
          revision: 2,
          author: "eli",
          question: "Confidential question",
          reply: "Private answer",
        },
      ]);
    if (path.endsWith("/design-room"))
      return send({
        project_id: "A",
        revision: roomRevision,
        elements: [],
        turns: [],
        source: "",
        threads: design.slice(1),
      });
    return send({ items: [] });
  });
  return {
    errors,
    posts,
    pins,
    privateRequests,
    audits,
    tasks,
    features,
    design,
  };
}

test("one project list distinguishes parallel workers, keeps filters and pins, and excludes teammates", async ({
  page,
}, info) => {
  const f = await project(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/app/projects/A/conversations");
  const list = page.getByRole("complementary", { name: "Threads" });
  await expect(
    list.getByRole("heading", { name: "Conversations" }),
  ).toBeVisible();
  const same = list.getByRole("button", {
    name: /^Review retry policy/,
  });
  await expect(same).toHaveCount(2);
  await expect(same.first()).toHaveAccessibleName(/#42.*Orders.*Claude Sonnet/);
  await expect(same.last()).toHaveAccessibleName(/#41.*Payments.*Codex GPT/);
  await expect(
    list.getByRole("button", { name: /^Needs your attention 2/ }),
  ).toBeVisible();
  await expect(list.getByRole("button", { name: /^Running 1/ })).toBeVisible();
  await expect(
    list.getByRole("link", { name: /Review changes for Review retry policy/ }),
  ).toHaveAttribute("href", /work=work_1.*view=review/);
  await expect(list.getByText("Fix invoice sort")).toBeVisible();
  await expect(list.getByRole("link", { name: "Order retries" })).toBeVisible();
  await expect(list.getByText("Someone else's work")).toHaveCount(0);
  expect(f.posts).toEqual([]);
  if (process.env.CONVERSATION_SCREENSHOTS)
    await page.screenshot({ path: info.outputPath("list.png") });
  await list.getByLabel("Filter by workspace").selectOption("ws_1");
  await expect(same).toHaveCount(1);
  await list.getByLabel("Search threads").fill("Sonnet");
  await expect(list.getByText("Outbox migration")).toHaveCount(0);
  const pin = list.getByRole("button", {
    name: /^Pin thread Review retry policy.*#42/,
  });
  await pin.focus();
  await expect(page.getByRole("tooltip")).toContainText(
    "Pin thread Review retry policy",
  );
  await pin.press("Space");
  await expect(
    list.getByRole("button", { name: "Unpin thread" }),
  ).toBeVisible();
  await list.getByRole("button", { name: "Clear filters" }).click();
  await page.reload();
  // A pinned decision stays in the attention section until it is resolved.
  await expect(
    list
      .locator('[data-section="attention"]')
      .getByRole("button", { name: "Unpin thread" }),
  ).toBeVisible();
  await expect(same.first()).toHaveAccessibleName(/#42.*Orders/);
  await list.getByRole("button", { name: /Filter threads by status/ }).click();
  await page.getByRole("menuitemradio", { name: /Needs review/ }).click();
  await expect(same).toHaveCount(1);
  await list.getByRole("button", { name: "Clear filters" }).click();
  await list.getByRole("button", { name: /Filter threads by status/ }).click();
  await page.getByRole("menuitemradio", { name: /Archived/ }).click();
  await expect(list.getByRole("link", { name: "Older idea" })).toBeVisible();
  await list.getByRole("button", { name: "Clear filters" }).click();
  await page.setViewportSize({ width: 320, height: 760 });
  await expect(
    list.getByRole("button", { name: "New design thread" }),
  ).toBeVisible();
  if (process.env.CONVERSATION_SCREENSHOTS)
    await page.screenshot({
      path: info.outputPath("phone.png"),
      fullPage: true,
    });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  const audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(audit.violations).toEqual([]);
  expect(f.posts).toEqual(["/ui-api/projects/A/conversation-preferences"]);
  expect(f.privateRequests).toEqual([]);
  expect(f.audits).toEqual([]);
  expect(f.errors).toEqual([]);
});

test("Design drafts follow their thread through the project list", async ({
  page,
}) => {
  const f = await project(page);
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto("/app/projects/A/conversations");
  await page.getByRole("button", { name: "New design thread" }).click();
  const editor = page.getByRole("textbox", {
    name: "Message the design assistant",
  });
  await editor.fill("Keep this local draft");
  await page.getByRole("link", { name: "Conversations", exact: true }).click();
  await page.getByRole("button", { name: /Filter threads by status/ }).click();
  await page.getByRole("menuitemradio", { name: /Unsent drafts/ }).click();
  await page.getByRole("link", { name: /^New thread/ }).click();
  await expect(editor).toHaveValue("Keep this local draft");
  expect(f.errors).toEqual([]);
});

for (const admin of [false, true])
  test(
    admin
      ? "admins can inspect another person's Design chat read-only"
      : "an ordinary member cannot open Audit by URL",
    async ({ page }) => {
      const f = await project(page, admin);
      await page.goto("/app/projects/A/settings?tab=audit");
      await expect(
        page.getByRole("heading", { name: "Project settings" }),
      ).toBeVisible();
      if (admin) {
        await expect(
          page
            .getByLabel("Audit worker")
            .getByRole("option", { name: "eli@example.org · Reconciliation" }),
        ).toHaveCount(1);
        await page.getByLabel("Audit source").selectOption("design");
        await page
          .getByLabel("Conversation to audit")
          .selectOption({ label: "eli@example.org · Customer migration" });
        await expect(page.getByText("Confidential question")).toBeVisible();
        await expect(page.getByText("Private answer")).toBeVisible();
        await expect(page.getByRole("textbox")).toHaveCount(0);
        expect(f.posts).toEqual([]);
      } else {
        await expect(
          page.getByRole("tab", { name: "General" }),
        ).toHaveAttribute("aria-selected", "true");
        await expect(page.getByRole("tab", { name: "Audit" })).toHaveCount(0);
        expect(f.audits).toEqual([]);
      }
      expect(f.errors).toEqual([]);
    },
  );

test("activity routes human decisions and groups private chats alongside published sibling outputs", async ({
  page,
}, info) => {
  const f = await project(page, false, true);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto("/app/projects/A/conversations");
  const list = page.getByRole("complementary", { name: "Threads" });
  const attention = list.locator('[data-section="attention"]');
  await expect(attention.getByText("Investigate failure")).toBeVisible();
  await expect(
    attention.getByRole("link", {
      name: /Retry a declined payment.*Test the example/,
    }),
  ).toHaveAttribute("href", /team\?feature=retry/);
  await expect(
    attention.getByRole("link", {
      name: /Update payment contract.*Shared outputs.*Review changes/,
    }),
  ).toHaveAttribute("href", /work=work_7.*view=review/);
  await expect(list.getByRole("button", { name: /^Running 2/ })).toBeVisible();
  await expect(list.getByText("Hold inventory")).toHaveCount(0);
  await expect(list.getByText("Customer segments")).toHaveCount(0);
  await expect(list.getByText("Awaiting feature test")).toBeVisible();
  if (process.env.CONVERSATION_SCREENSHOTS)
    await page.screenshot({
      path: info.outputPath("activity.png"),
      fullPage: true,
    });
  await list.getByRole("button", { name: "By feature" }).click();
  const checkout = list
    .locator('[data-section="feature"]')
    .filter({ hasText: "Guest checkout" });
  await expect(
    checkout.getByRole("button", {
      name: /^Guest checkout.*3 running.*2 yours/,
    }),
  ).toBeVisible();
  await expect(
    checkout.getByRole("link", { name: /Hold inventory.*Shared outputs/ }),
  ).toHaveAttribute("href", /work=work_6/);
  await expect(
    checkout.getByRole("button", {
      name: /Check account eligibility.*Identity/,
    }),
  ).toBeVisible();
  await expect(list.getByText("Rebuild customer search")).toHaveCount(0);
  await expect(
    checkout.getByRole("link", { name: "Open feature Guest checkout" }),
  ).toHaveAttribute("href", /team\?feature=checkout/);
  if (process.env.CONVERSATION_SCREENSHOTS)
    await page.screenshot({
      path: info.outputPath("features.png"),
      fullPage: true,
    });
  await checkout.getByRole("button", { name: /^Guest checkout/ }).click();
  await expect(checkout.getByText("Check account eligibility")).toHaveCount(0);
  await list.getByLabel("Search threads").fill("OrderPlaced");
  await expect(checkout.getByText("Check account eligibility")).toBeVisible();
  await expect(list.getByText("Update payment contract")).toHaveCount(0);
  await list.getByRole("button", { name: "Clear filters" }).click();
  await checkout.getByRole("button", { name: /^Guest checkout/ }).click();
  await page.setViewportSize({ width: 320, height: 760 });
  await expect(
    checkout.getByRole("button", { name: "Private chat for Guest checkout" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  if (process.env.CONVERSATION_SCREENSHOTS)
    await page.screenshot({
      path: info.outputPath("features-phone.png"),
      fullPage: true,
    });
  const audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(audit.violations).toEqual([]);
  expect(f.posts).toEqual([]);
  expect(f.audits).toEqual([]);
  expect(f.privateRequests).toEqual([]);
  expect(f.errors).toEqual([]);
});

test("feature chat opens a private discussion, navigates real task links and keeps the user's draft", async ({
  page,
}, info) => {
  const f = await project(page, false, true);
  await page.setViewportSize({ width: 1600, height: 960 });
  await page.goto("/app/projects/A/conversations");
  await page.getByRole("button", { name: "By feature" }).click();
  await page
    .getByRole("button", { name: "Private chat for Guest checkout" })
    .click();
  await expect(page).toHaveURL(/thread=feature_chat/);
  await expect(
    page.getByRole("heading", { name: "Discuss this feature" }),
  ).toBeVisible();
  const editor = page.getByRole("textbox", {
    name: "Message the design assistant",
  });
  if (process.env.CONVERSATION_SCREENSHOTS)
    await page.screenshot({ path: info.outputPath("chat.png") });
  await page.getByRole("button", { name: "What needs my attention?" }).click();
  await expect(editor).toHaveValue("What needs my attention?");
  await page.getByRole("button", { name: "Linked tasks (4)" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("link", { name: /Your chat/ })).toHaveCount(3);
  await expect(
    dialog.getByRole("link", { name: /Hold inventory.*Shared outputs/ }),
  ).toHaveAttribute("href", /work=work_6/);
  await page.keyboard.press("Escape");
  await editor.fill("Keep my architecture notes private");
  await page.getByRole("link", { name: "Conversations", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "By feature" }),
  ).toHaveAttribute("aria-pressed", "true");
  await page
    .getByRole("link", { name: /Guest checkout.*Draft.*Private feature chat/ })
    .click();
  await expect(editor).toHaveValue("Keep my architecture notes private");
  await page.setViewportSize({ width: 320, height: 760 });
  await expect(editor).toBeInViewport();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  if (process.env.CONVERSATION_SCREENSHOTS)
    await page.screenshot({ path: info.outputPath("chat-phone.png") });
  expect(f.posts).toEqual(["/ui-api/projects/A/design-room/threads"]);
  expect(f.design.filter((t) => t.feature_id === "checkout")).toHaveLength(1);
  expect(f.audits).toEqual([]);
  expect(f.privateRequests.filter((p) => p.includes("/work_"))).toEqual([]);
  expect(f.errors).toEqual([]);
});

test("an archived feature chat opens the original discussion and restores only on request", async ({
  page,
}) => {
  const f = await project(page, false, true);
  f.design.push({
    id: "earlier",
    feature_id: "checkout",
    title: "Payment design choices",
    archived: true,
  });
  await page.goto("/app/projects/A/conversations");
  await page.getByRole("button", { name: "By feature" }).click();
  await expect(page.getByText("Payment design choices")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Private chat for Guest checkout" })
    .click();
  await expect(page).toHaveURL(/thread=earlier/);
  const restore = page.getByRole("button", { name: "Restore feature chat" });
  await expect(restore).toBeVisible();
  expect(f.posts).toEqual(["/ui-api/projects/A/design-room/threads"]);
  await restore.click();
  await expect(restore).toHaveCount(0);
  await page.getByRole("link", { name: "Conversations", exact: true }).click();
  await expect(
    page.getByRole("link", {
      name: /Payment design choices.*Private feature chat/,
    }),
  ).toBeVisible();
  expect(f.posts).toEqual([
    "/ui-api/projects/A/design-room/threads",
    "/ui-api/projects/A/design-room/thread-state",
  ]);
  expect(f.errors).toEqual([]);
});

test("a newer handoff removes private controls and planned work opens task details", async ({
  page,
}) => {
  const f = await project(page, false, true);
  f.features[0].work_ids.push("work_4");
  f.tasks[4].work.latest_attempt_id = "";
  let handedOff = false;
  await page.route("**/ui-api/board?*", (r) =>
    r.fulfill({
      json: {
        items: f.tasks.map((card) =>
          card.id !== "work_5" || !handedOff
            ? card
            : {
                ...card,
                work: {
                  ...card.work,
                  controller_id: "eli",
                  chat_access: "outputs",
                  specification_path: "",
                  updated_at: "2026-12-02T14:01:00Z",
                },
              },
        ),
      },
    }),
  );
  await page.goto("/app/projects/A/conversations");
  const list = page.getByRole("complementary", { name: "Threads" });
  await list.getByRole("button", { name: "By feature" }).click();
  await expect(
    list.getByRole("link", { name: /Someone else's work.*Task details/ }),
  ).toHaveAttribute("href", /team\?work=work_4/);
  const privateTask = list.getByRole("button", {
    name: /^Check account eligibility/,
  });
  await expect(privateTask).toBeVisible();
  handedOff = true;
  await expect(
    list.getByRole("link", {
      name: /Check account eligibility.*Shared outputs/,
    }),
  ).toBeVisible({ timeout: 10000 });
  await expect(privateTask).toHaveCount(0);
  await list.getByRole("button", { name: "Activity", exact: true }).click();
  await expect(list.getByText("Check account eligibility")).toHaveCount(0);
  expect(f.posts).toEqual([]);
  expect(f.errors).toEqual([]);
});

test("capacity waits stay out of decisions and an empty feature view offers planning", async ({
  page,
}) => {
  const f = await project(page);
  f.tasks[3].work.state = "blocked";
  await page.goto("/app/projects/A/conversations");
  const list = page.getByRole("complementary", { name: "Threads" });
  await expect(
    list.locator('[data-section="pending"]').getByText("Waiting for capacity"),
  ).toBeVisible();
  await expect(
    list.locator('[data-section="attention"]').getByText("Outbox migration"),
  ).toHaveCount(0);
  await list.getByRole("button", { name: "By feature" }).click();
  await expect(list.getByRole("link", { name: "New feature" })).toHaveAttribute(
    "href",
    /team\?feature=new/,
  );
  expect(f.posts).toEqual([]);
  expect(f.errors).toEqual([]);
});

test("a feature decision opens the shared review and the same private chat from there", async ({
  page,
}, info) => {
  const f = await project(page, false, true);
  await page.setViewportSize({ width: 1366, height: 860 });
  await page.goto("/app/projects/A/conversations");
  await page
    .getByRole("button", { name: "Switch to light theme", exact: true })
    .click();
  const list = page.getByRole("complementary", { name: "Threads" });
  await list.getByRole("button", { name: /Filter threads by status/ }).click();
  await page.getByRole("menuitemradio", { name: /Needs attention/ }).click();
  await expect(list.getByText("Check account eligibility")).toHaveCount(0);
  await expect(
    list.getByRole("link", { name: /Test the example/ }),
  ).toBeVisible();
  if (process.env.CONVERSATION_SCREENSHOTS)
    await page.screenshot({
      path: info.outputPath("light.png"),
      fullPage: true,
      animations: "disabled",
    });
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze()
    ).violations,
  ).toEqual([]);
  await list.getByRole("link", { name: /Test the example/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByText("Retry a declined payment", { exact: true }).first(),
  ).toBeVisible();
  await dialog
    .getByRole("button", { name: "Private chat for Retry a declined payment" })
    .click();
  await expect(page).toHaveURL(/thread=feature_chat/);
  await expect(
    page.getByRole("button", { name: "Linked tasks (1)" }),
  ).toBeVisible();
  expect(f.posts).toEqual(["/ui-api/projects/A/design-room/threads"]);
  expect(f.design.filter((t) => t.feature_id === "retry")).toHaveLength(1);
  expect(f.errors).toEqual([]);
});

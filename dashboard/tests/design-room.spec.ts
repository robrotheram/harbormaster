import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { openDiagram, newWikiItem } from "./design-room-view";

test("a design plan starts from the shared design brief and reopens with the saved edits", async ({
  page,
}) => {
  const overview = "flowchart LR\n  Worker --> Checkpoint";
  const detail = "sequenceDiagram\n  Worker->>Store: Load checkpoint";
  const snippet = ["```harbormaster-diagram", "project_one/detail", "```"].join(
    "\n",
  );
  let detailTitle = "Checkpoint replay";
  let report = "",
    revision = 0;
  let finishDraft!: () => void;
  const drafting = new Promise<void>((resolve) => {
    finishDraft = resolve;
  });
  await page.route("**/ui-api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: { items: [{ id: "project_one", name: "Plan review" }] },
      });
    if (path === "/ui-api/workspaces")
      return route.fulfill({
        json: {
          items: [{ id: "ws_one", project_id: "project_one", ready: true }],
        },
      });
    if (path.endsWith("/draft-document")) {
      expect(route.request().postDataJSON().question).toBe("Explain recovery");
      await drafting;
      return route.fulfill({
        json: {
          base_revision: revision,
          markdown:
            "# Recovery design\n\n## Verification\nRestart from a checkpoint.\n\n" +
            snippet,
        },
      });
    }
    if (path.endsWith("/design-room/report")) {
      const input = route.request().postDataJSON();
      expect(input.base_revision).toBe(revision);
      report = input.markdown;
      revision++;
      return route.fulfill({ json: { revision, report_revision: revision } });
    }
    if (path.endsWith("/design-room"))
      return route.fulfill({
        json: {
          project_id: "project_one",
          elements: [],
          revision,
          overview_title: "Recovery overview",
          source: overview,
          diagrams: [
            { id: "detail", title: detailTitle, source: detail },
            { id: "future", title: "Future view", source: "" },
            {
              id: "broken",
              title: "Incomplete sketch",
              source: "invalid diagram",
            },
          ],
          brief: "Workers resume from their last checkpoint.",
          report_revision: revision,
          report,
        },
      });
    return route.fulfill({ json: { items: [] } });
  });
  await page.setViewportSize({ width: 1920, height: 900 });
  await page.goto("/app/projects/project_one/design");
  const composer = page.getByLabel("Message the design assistant");
  const toolbar = page.getByRole("group", { name: "Report actions" });
  await expect(
    page.getByRole("heading", { level: 1, name: "Documentation" }),
  ).toBeVisible();
  await expect(composer).toBeHidden();
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  const navigation = page.getByRole("navigation", {
    name: "Project navigation",
  });
  await expect(
    navigation.getByRole("link", { name: "Documentation" }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    navigation.getByRole("link", { name: /^(Whiteboard|Conversation)$/ }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Design conversation" }),
  ).toHaveCount(0);
  await expect(toolbar).toBeVisible();
  const pages = page.getByRole("region", { name: "Document pages" });
  const article = page.getByRole("article", { name: "Report content" });
  await expect(article).toBeVisible();
  // Measure both elements in one frame while the navigation panel animates.
  const { narrower, offset } = await pages.evaluate((pane) => {
    const viewport = pane.getBoundingClientRect();
    const paper = pane.querySelector("article")!.getBoundingClientRect();
    return {
      narrower: paper.width < viewport.width,
      offset: Math.abs(
        paper.x + paper.width / 2 - viewport.x - viewport.width / 2,
      ),
    };
  });
  expect(narrower).toBe(true);
  expect(offset).toBeLessThan(2);
  await openDiagram(page, "Recovery overview");
  await expect(toolbar).toBeHidden();
  await page.getByRole("button", { name: "Edit with AI" }).click();
  await composer.fill("Draft a recovery plan");
  await page.goBack();
  await expect(pages).toBeVisible();
  await expect(
    pages.getByRole("button", { name: "Propose ticket" }),
  ).toHaveCount(0);
  await expect(article).toContainText(
    "Workers resume from their last checkpoint.",
  );
  await expect(article.getByRole("img")).toHaveCount(0);
  await expect(
    page
      .getByRole("navigation", { name: "Documentation pages" })
      .locator('a[href*="diagram="]'),
  ).toHaveCount(4);
  await expect(composer).toBeEmpty();
  await openDiagram(page);
  await expect(composer).toHaveValue("Draft a recovery plan");
  await page.goBack();
  await toolbar.getByRole("button", { name: "Write document" }).click();
  const markdown = page.getByLabel("Design plan Markdown");
  await expect(markdown).toHaveValue(
    /## Purpose and scope\nWorkers resume from their last checkpoint[\s\S]*## Delivery and verification/,
  );
  await expect(markdown).toBeFocused();
  const editorBox = (await markdown.boundingBox())!;
  const paneBox = (await page.locator(".plan-document-pane").boundingBox())!;
  expect(editorBox.x).toBeCloseTo(paneBox.x);
  expect(editorBox.width).toBeCloseTo(paneBox.width);
  expect(editorBox.height).toBeCloseTo(paneBox.height);
  const format = toolbar.getByRole("group", { name: "Markdown formatting" });
  const titleBox = (await page.locator(".plan-page-title").boundingBox())!;
  const formatBox = (await format.boundingBox())!;
  const saveBox = (await toolbar
    .getByRole("button", { name: "Save document" })
    .boundingBox())!;
  const preview = toolbar.getByRole("button", { name: "Preview Markdown" });
  const previewBox = (await preview.boundingBox())!;
  expect(titleBox.x - paneBox.x).toBeLessThan(40);
  expect(saveBox.y).toBe(previewBox.y);
  expect(saveBox.x + saveBox.width).toBeLessThan(previewBox.x);
  expect(
    paneBox.x + paneBox.width - previewBox.x - previewBox.width,
  ).toBeLessThan(40);
  expect(
    Math.abs(formatBox.x + formatBox.width / 2 - paneBox.x - paneBox.width / 2),
  ).toBeLessThan(40);
  const draftText = "# Retry design\n\nKeep the last checkpoint.";
  await markdown.fill(draftText);
  await markdown.evaluate((node: HTMLTextAreaElement) =>
    node.setSelectionRange(16, 20),
  );
  await format.getByRole("button", { name: "Bold", exact: true }).click();
  await expect(markdown).toHaveValue(
    "# Retry design\n\n**Keep** the last checkpoint.",
  );
  await expect(markdown).toBeFocused();
  await markdown.fill(draftText);
  await markdown.evaluate((field: HTMLTextAreaElement) =>
    field.setSelectionRange(16, 16),
  );
  await format.getByRole("button", { name: "Insert diagram" }).click();
  const picker = page.getByRole("dialog", { name: "Project diagrams" });
  await expect(picker.getByText("Future view")).toHaveCount(0);
  await picker
    .getByRole("button", { name: "Insert Checkpoint replay" })
    .click();
  await expect(markdown).toBeFocused();
  await expect(markdown).toHaveValue(
    "# Retry design\n\n" + snippet + "\n\nKeep the last checkpoint.",
  );
  await preview.click();
  await expect(article.getByRole("img", { name: detailTitle })).toHaveCount(1);
  await expect(article).toContainText(
    /Retry design\s*Checkpoint replay\s*Keep the last checkpoint/,
  );
  await expect(
    article
      .getByRole("region", { name: "Architecture diagrams" })
      .getByRole("img", { name: detailTitle }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Retry design" }),
  ).toBeVisible();
  const unsaved = toolbar.getByRole("status").filter({ hasText: "Unsaved" });
  const save = toolbar.getByRole("button", { name: "Save document" });
  const cancel = toolbar.getByRole("button", { name: "Cancel" });
  await expect(unsaved).toBeVisible();
  await expect(save).toBeEnabled();
  await expect(cancel).toBeVisible();
  const write = toolbar.getByRole("button", { name: "Write Markdown" });
  expect(await write.boundingBox()).toEqual(previewBox);
  await write.click();
  await save.click();
  await expect(
    toolbar.getByRole("button", { name: "Edit Markdown" }),
  ).toBeVisible();
  await expect(
    toolbar.getByRole("button", { name: "Revise from room" }),
  ).toHaveCount(0);
  detailTitle = "Checkpoint processing";
  await page.reload();
  await expect(article.getByRole("img", { name: detailTitle })).toHaveCount(1);
  await expect(
    page.getByRole("heading", { name: "Retry design" }),
  ).toBeVisible();
  await expect(
    page.getByText("Keep the last checkpoint.", { exact: true }),
  ).toBeVisible();
  const assistant = page.getByRole("button", { name: "Draft with AI" });
  await expect(assistant).toHaveAttribute("aria-pressed", "false");
  await assistant.press("Enter");
  await expect(assistant).toHaveAttribute("aria-pressed", "true");
  await expect(assistant).toHaveAttribute("aria-expanded", "true");
  await expect(composer).toBeFocused();
  await composer.fill("Explain recovery");
  await page.getByRole("button", { name: "Draft design document" }).click();
  await expect(page.getByRole("button", { name: "Drafting…" })).toBeVisible();
  finishDraft();
  await expect(
    page.getByRole("heading", { name: "Recovery design" }),
  ).toBeVisible();
  expect(report).toContain("Keep the last checkpoint.");
  await expect(unsaved).toBeInViewport({ ratio: 1 });
  await expect(save).toBeEnabled();
  await expect(write).toBeVisible();
  await composer.fill("Add another example");
  await expect(page.locator("#room-send-blocker")).toHaveCount(0);
  await expect(
    page.getByRole("button", {
      name: "Save or cancel the draft to send another request",
    }),
  ).toBeDisabled();
  await page.setViewportSize({ width: 390, height: 844 });
  for (const control of [unsaved, cancel, save, write])
    await expect(control).toBeInViewport({ ratio: 1 });
  await save.click();
  await expect(
    toolbar.getByRole("button", { name: "Edit Markdown" }),
  ).toBeVisible();
  expect(report).toContain("Restart from a checkpoint.");
  expect(report).not.toContain("sequenceDiagram");
  await expect(unsaved).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Draft design document" }),
  ).toBeEnabled();
  await composer.fill("Explain recovery");
  await page.getByRole("button", { name: "Draft design document" }).click();
  await expect(toolbar.getByText("No changes")).toBeVisible();
  await expect(save).toBeDisabled();
  await cancel.press("Enter");
  await assistant.press("Space");
  await expect(assistant).toHaveAttribute("aria-pressed", "false");
  await expect(composer).toBeHidden();
  await toolbar.getByRole("button", { name: "Edit Markdown" }).click();
  await expect(unsaved).toBeHidden();
  await expect(markdown).toBeVisible();
  await expect(format).toBeInViewport({ ratio: 1 });
  await openDiagram(page);
  await expect(format).toBeHidden();
  await page.goBack();
  await toolbar.getByRole("button", { name: "Cancel" }).click();
  for (const format of ["Markdown", "HTML", "PDF"]) {
    await toolbar.getByRole("button", { name: "Export", exact: true }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: "Download " + format }).click();
    const file = await download;
    const contents = await readFile((await file.path())!);
    if (format === "Markdown") {
      expect(contents.toString()).not.toContain(overview);
      expect(contents.toString()).toContain(detail);
      expect(contents.toString()).not.toContain("## Architecture diagrams");
      expect(contents.toString()).not.toContain("harbormaster-diagram");
    } else if (format === "HTML") {
      expect(contents.toString().match(/<img /g)).toHaveLength(1);
      expect(contents.toString()).not.toContain("data-report-control");
      expect(contents.toString()).toContain("data:image/svg+xml,");
    } else {
      expect(contents.subarray(0, 5).toString()).toBe("%PDF-");
      expect(
        contents.toString("latin1").match(/\/Subtype \/Image/g)?.length,
      ).toBeGreaterThanOrEqual(1);
    }
  }
});

test("the conversation shows a pending question and restores it on failure from a legacy design link", async ({
  page,
}) => {
  let release!: () => void;
  const waitForFailure = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/ui-api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: { items: [{ id: "project_one", name: "Review" }] },
      });
    if (path === "/ui-api/workspaces")
      return route.fulfill({
        json: {
          items: [{ id: "ws_one", project_id: "project_one", ready: true }],
        },
      });
    if (path.endsWith("/design-room"))
      return route.fulfill({
        json: {
          project_id: "project_one",
          elements: [],
          revision: 0,
          report: "# Design",
        },
      });
    if (path.endsWith("/ask")) {
      expect(route.request().postDataJSON().edit_board).toBe(false);
      await waitForFailure;
      return route.fulfill({
        status: 503,
        json: { error: "DESIGN_ASSISTANT_UNAVAILABLE" },
      });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/projects/project_one/design?view=conversation");
  await expect(page).toHaveURL(/conversations\?view=conversation$/);
  const field = page.getByLabel("Message the design assistant");
  const starter = page.getByRole("button", {
    name: "Which decisions are still open?",
  });
  await starter.click();
  await expect(field).toHaveValue("Which decisions are still open?");
  await expect(field).toBeFocused();
  await expect(starter).toBeDisabled();
  const question = "Why use a single worker?";
  await field.fill(question);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  const message = page
    .getByRole("region", { name: "Design conversation" })
    .getByText(question, { exact: true });
  try {
    await expect(message).toBeVisible();
    await expect(field).toBeEmpty();
  } finally {
    release();
  }
  await expect(field).toHaveValue(question);
  await expect(message).toHaveCount(0);
});

test("reading earlier turns preserves the scroll position when a teammate posts", async ({
  page,
}) => {
  const project = "project_one";
  let latest = 12;
  let notify: (() => void) | undefined;
  await page.routeWebSocket("**/design-room/live*", (socket) => {
    notify = () => socket.send(JSON.stringify({ connections: 2 }));
    notify();
  });
  await page.route("**/ui-api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: { items: [{ id: project, name: "Team design" }] },
      });
    if (path.endsWith("/design-room"))
      return route.fulfill({
        json: {
          project_id: project,
          revision: latest,
          elements: [],
          source: "",
          turns: Array.from({ length: 12 }, (_, i) => {
            const revision = latest - 11 + i;
            return {
              revision,
              author: "operator",
              question: "Review decision " + revision,
              reply: "Design decision " + revision,
              board: { status: "discussion" },
            };
          }),
        },
      });
    return route.fulfill({ json: { items: [] } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/app/projects/" + project + "/design?view=conversation");
  const feed = page.getByRole("region", { name: "Design conversation" });
  const jump = page.getByRole("button", { name: "Jump to latest" });
  await expect(
    feed.getByText("Design decision 12", { exact: true }),
  ).toBeInViewport();
  await expect(jump).toBeHidden();
  await feed.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(jump).toBeVisible();
  latest++;
  notify?.();
  await expect(
    feed.getByText("Design decision 13", { exact: true }),
  ).toBeAttached();
  await expect(
    feed.getByText("Design decision 1", { exact: true }),
  ).toBeInViewport();
  await expect(feed.getByText("Discussion only")).toHaveCount(0);
  await jump.focus();
  await jump.press("Enter");
  await expect(jump).toBeHidden();
  await expect(feed).toBeFocused();
  await expect(
    feed.getByText("Design decision 13", { exact: true }),
  ).toBeInViewport();
});

test("an empty catalog links to personal accounts and recovers without worker setup", async ({
  page,
}) => {
  const model = { provider: "codex", model: "design-model" };
  let connected = false;
  const actions: string[] = [];
  await page.route("**/ui-api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const send = (json: unknown) => route.fulfill({ json });
    if (path === "/ui-api/projects")
      return send({ items: [{ id: "project_one", name: "Design project" }] });
    if (path === "/ui-api/workspaces")
      return send({
        items: [
          {
            id: "ws_one",
            project_id: "project_one",
            ready: true,
            state: "READY",
            project_agent: true,
            name: "Design worker",
          },
        ],
      });
    if (path.endsWith("/capabilities"))
      return send({ requires_agent_selection: true });
    if (path.endsWith("/models"))
      return send({ workspace_id: "ws_one", items: connected ? [model] : [] });
    if (path.endsWith("/design-room"))
      return send({
        project_id: "project_one",
        elements: [],
        report: "Review the plan",
        revision: 20,
      });
    if (path.endsWith("/ask")) actions.push(path);
    return send({ items: [] });
  });
  await page.goto("/app/projects/project_one/design?diagram=overview");
  await page.getByRole("button", { name: "Edit with AI" }).click();
  const ask = page.getByRole("button", { name: "Update whiteboard" });
  await page
    .getByLabel("Message the design assistant")
    .fill("What should we test?");
  await expect(ask).toBeDisabled();
  await expect(
    page.getByRole("link", { name: "Check subscriptions" }),
  ).toHaveAttribute("href", /connections.*agents/);
  await expect(
    page.locator(".conversation-composer .thread-composer-hint"),
  ).toHaveCount(0);
  connected = true;
  await page.goto("/app/projects/project_one/design?diagram=overview");
  await page.getByRole("button", { name: "Edit with AI" }).click();
  await page
    .getByLabel("Message the design assistant")
    .fill("What should we test?");
  await page.getByRole("button", { name: /Choose model/ }).click();
  await page
    .getByLabel("Model", { exact: true })
    .selectOption({ label: "design-model · Codex" });
  await expect(ask).toBeEnabled();
  expect(actions).toEqual([]);
});

test("a saved legacy worker is ignored and typing prepares the personal agent", async ({
  page,
}) => {
  const project = "project_one";
  const model = { provider: "codex", model: "gpt-6.1-terra" };
  await page.addInitScript(
    ({ project, model }) =>
      sessionStorage.setItem(
        "design-room.worker." + project,
        JSON.stringify({ worker: "ws_old", selection: model }),
      ),
    { project, model },
  );
  let created = false,
    ready = false;
  const calls: string[] = [];
  const personal = () => ({
    id: "ws_personal",
    project_id: project,
    project_agent: true,
    ready,
    state: ready ? "READY" : "STOPPED",
  });
  await page.route("**/ui-api/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const send = (json: unknown) => route.fulfill({ json });
    if (path === "/ui-api/projects")
      return send({ items: [{ id: project, name: "Sample project" }] });
    if (path.endsWith("/capabilities"))
      return send({ requires_agent_selection: true });
    if (path.endsWith("/design-room"))
      return send({ project_id: project, elements: [], revision: 1 });
    if (path === "/ui-api/workspaces") {
      if (req.method() === "POST") {
        expect(req.postDataJSON()).toEqual({
          project_id: project,
          project_agent: true,
        });
        calls.push("create");
        created = true;
        return send(personal());
      }
      return send({
        items: [
          { id: "ws_old", ready: true, project_id: project },
          { id: "ws_other", ready: false, project_id: project },
          ...(created ? [personal()] : []),
        ],
      });
    }
    if (path.endsWith("/ws_personal/start")) {
      calls.push("start");
      ready = true;
      return send(personal());
    }
    if (path.endsWith("/models")) {
      calls.push(path);
      return send({
        workspace_id: "ws_personal",
        items: [{ provider: "codex", model: "other" }, model],
      });
    }
    if (path.endsWith("/ask")) {
      expect(req.postDataJSON()).not.toHaveProperty("workspace_id");
      expect(req.postDataJSON().selection).toEqual(model);
      calls.push("ask");
      return send({ revision: 2 });
    }
    return send({ items: [] });
  });
  await page.goto("/app/projects/project_one/design?diagram=overview");
  await page.getByRole("button", { name: "Edit with AI" }).click();
  const draft = page.getByLabel("Message the design assistant");
  await expect(draft).toBeVisible();
  expect(calls).toEqual([]);
  await draft.fill("What is the best approach to this plan?");
  const ask = page.getByRole("button", { name: "Update whiteboard" });
  await expect(ask).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Choose model: gpt-6.1-terra" }),
  ).toBeVisible();
  await expect(
    page.locator(".conversation-composer .thread-composer-hint"),
  ).toHaveCount(0);
  await ask.click();
  await expect
    .poll(() => calls)
    .toEqual([
      "create",
      "start",
      "/ui-api/workspaces/ws_personal/models",
      "ask",
    ]);
});

test("two rooms publish, merge separate changes and protect overlapping drafts", async ({
  browser,
}) => {
  const ctx = await browser.newContext();
  const sockets = new Set<import("@playwright/test").WebSocketRoute>();
  let source =
    'flowchart LR\n  A["Browser"]\n  B["Lambda"]\n  C["Database"]\n  A --> B\n  B --> C';
  let revision = 1;
  let turns: unknown[] = [];
  function notify() {
    for (const s of sockets)
      s.send(JSON.stringify({ connections: sockets.size }));
  }
  await ctx.routeWebSocket("**/design-room/live*", (socket) => {
    sockets.add(socket);
    notify();
    socket.onClose(() => {
      sockets.delete(socket);
    });
  });
  await ctx.route("**/ui-api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const send = (json: unknown) => route.fulfill({ json });
    if (path === "/ui-api/projects")
      return send({ items: [{ id: "project_one", name: "Board test" }] });
    if (path === "/ui-api/workspaces")
      return send({
        items: [{ id: "ws_one", project_id: "project_one", ready: true }],
      });
    if (path.endsWith("/design-room")) {
      if (route.request().method() === "POST") {
        const data = route.request().postDataJSON();
        expect(data.revision).toBe(revision);
        source = data.source;
        revision++;
        notify();
        return send({ revision });
      }
      return send({
        project_id: "project_one",
        revision,
        source,
        elements: [{ id: "board", type: "mermaid" }],
        turns,
      });
    }
    if (path.endsWith("/ask")) {
      const data = route.request().postDataJSON();
      expect(data.board_format).toBe("mermaid");
      expect(data.selected).toEqual(["A"]);
      expect(data.edit_board).toBe(true);
      source += '\n  C --> E["Event log"]';
      revision++;
      turns = [
        {
          revision,
          question: data.question,
          reply: "Added the log.",
          board: { status: "applied", elements: ["board"] },
        },
      ];
      notify();
      return send({ revision });
    }
    return send({ items: [] });
  });
  const [alice, bob] = await Promise.all([ctx.newPage(), ctx.newPage()]);
  await Promise.all(
    [alice, bob].map((p) =>
      p.goto("/app/projects/project_one/design?diagram=overview"),
    ),
  );
  const board = (p: typeof alice) =>
    p.getByRole("region", { name: "Shared whiteboard" });
  await expect(
    board(bob).locator("svg").getByText("Lambda", { exact: true }),
  ).toBeVisible();
  for (const p of [alice, bob])
    await p.getByRole("button", { name: "Edit source" }).click();
  await alice
    .getByLabel("Mermaid source")
    .fill(source.replace("Browser", "Client"));
  await bob
    .getByLabel("Mermaid source")
    .fill(source.replace("Database", "RDS"));
  await alice.getByRole("button", { name: "Publish diagram" }).click();
  await expect(bob.getByLabel("Mermaid source")).toHaveValue(
    /Client[\s\S]*RDS/,
  );
  await bob.getByRole("button", { name: "Publish diagram" }).click();
  await expect(
    board(alice).locator("svg").getByText("RDS", { exact: true }),
  ).toBeVisible();
  for (const p of [alice, bob])
    await p.getByRole("button", { name: "Edit source" }).click();
  await alice
    .getByLabel("Mermaid source")
    .fill(source.replace("Client", "Web app"));
  await bob
    .getByLabel("Mermaid source")
    .fill(source.replace("Client", "Portal"));
  await alice.getByRole("button", { name: "Publish diagram" }).click();
  await expect(
    bob.getByRole("button", { name: "Keep editing my version" }),
  ).toBeVisible();
  await expect(
    bob.getByRole("button", { name: "Publish diagram" }),
  ).toBeDisabled();
  await bob.getByRole("button", { name: "Cancel edit" }).click();
  await board(alice).locator(".pele-node[data-id=A]").click();
  await alice.getByRole("button", { name: "Edit with AI" }).click();
  const draft = alice.getByLabel(/Discuss selection/);
  await draft.fill("Add an event log");
  await draft.press("Shift+Enter");
  await draft.press("s");
  await expect(draft).toHaveValue("Add an event log\ns");
  await draft.press("Enter");
  await expect(board(bob).locator("svg").getByText("Event log")).toBeVisible();
  await alice.setViewportSize({ width: 390, height: 844 });
  const footer = alice.locator(".thread-footer");
  await expect(footer).toBeInViewport({ ratio: 1 });
  await expect(board(alice)).toBeVisible();
  await alice.getByRole("button", { name: "Pages", exact: true }).click();
  await alice.getByRole("link", { name: "Design plan", exact: true }).click();
  await expect(
    alice.getByRole("region", { name: "Design plan" }),
  ).toBeVisible();
  await expect(footer).toBeInViewport({ ratio: 1 });
  expect(
    Math.abs(
      (await footer.boundingBox())!.y +
        (await footer.boundingBox())!.height -
        844,
    ),
  ).toBeLessThan(2);
  await openDiagram(alice);
  await alice.setViewportSize({ width: 1280, height: 850 });
  await expect(bob.getByRole("button", { name: "Download .mmd" })).toHaveCount(
    0,
  );
  await expect(
    bob.getByRole("button", { name: /Approve and implement/ }),
  ).toHaveCount(0);
  await expect(
    bob.getByRole("button", { name: "Connect components" }),
  ).toHaveCount(0);
  for (const name of ["Note", "Laser"]) {
    const tool = board(alice).getByRole("button", { name, exact: true });
    await tool.click();
    await expect(tool).toHaveAttribute("aria-pressed", "true");
    expect(await tool.getAttribute("title")).toBeNull();
    await expect(
      board(alice).locator(".annotation-tools").getByRole("status"),
    ).toHaveCount(0);
  }
  await expect(
    board(alice).getByRole("button", { name: "Add component" }),
  ).toHaveCount(0);
  const actions = board(alice).getByRole("group", {
    name: "Diagram source and notes",
  });
  await expect(
    actions.getByRole("button", { name: "Notes", exact: true }),
  ).toBeVisible();
  await actions.getByRole("button", { name: "Edit source" }).click();
  await expect(alice.getByLabel("Mermaid source")).toHaveValue(source);
  await ctx.close();
});

test("existing proposals remain available after removing task generation", async ({
  page,
}) => {
  const project = "project_one";
  const path = "/app/projects/" + project + "/design";
  let revision = 1;
  const tickets: {
    id: string;
    title: string;
    description: string;
    work_id?: string;
  }[] = [
    {
      id: "suggest_one",
      title: "Resume from a checkpoint",
      description:
        "Resume the last saved step. Verify that completed steps run once.",
    },
  ];
  const turns: {
    revision: number;
    author: string;
    question: string;
    reply: string;
    suggested_tasks?: string[];
    reply_to_task?: { id: string; title: string };
  }[] = [
    {
      revision,
      author: "operator",
      question: "Suggest tasks",
      reply: tickets[0].description,
      suggested_tasks: [tickets[0].id],
    },
  ];
  let creates = 0;
  let workersAvailable = true;
  let commentKey = "";
  await page.route("**/ui-api/**", (route) => {
    const url = new URL(route.request().url());
    const send = (json: unknown) => route.fulfill({ json });
    if (url.pathname === "/ui-api/projects")
      return send({ items: [{ id: project, name: "Design project" }] });
    if (url.pathname === "/ui-api/workspaces")
      return send({
        items: (workersAvailable ? ["Primary", "Backup"] : []).map((name) => ({
          id: "ws_" + name,
          name,
          project_id: project,
          ready: true,
        })),
      });
    if (url.pathname === "/ui-api/board")
      return send({
        items: tickets
          .filter((t) => t.work_id)
          .map((t) => ({
            id: t.work_id,
            project_id: project,
            design_ticket_id: t.id,
            stage: "planned",
            revision: 1,
            title: t.title,
            description: t.description,
            work: {
              id: t.work_id,
              project_id: project,
              state: "planned",
              kind: "software",
              updated_at: "2026-12-01T00:00:00Z",
            },
          })),
      });
    if (url.pathname.endsWith("/design-room"))
      return send({
        project_id: project,
        revision,
        elements: [],
        source: "",
        brief: "Resume a failed run from its last checkpoint.",
        tickets,
        turns,
      });
    if (url.pathname.endsWith("/ticket-comment")) {
      const { id, comment_id, text } = route.request().postDataJSON();
      expect(id).toBe(tickets[0].id);
      expect(text).toBe("Measure recovery time.");
      if (!commentKey) {
        commentKey = comment_id;
        return route.fulfill({
          status: 503,
          json: { error: "STORAGE_UNAVAILABLE" },
        });
      }
      expect(comment_id).toBe(commentKey);
      turns.push({
        revision: ++revision,
        author: "operator",
        question: text,
        reply: "",
        reply_to_task: { id, title: tickets[0].title },
      });
      return send({ ok: true });
    }
    if (url.pathname.endsWith("/create-ticket")) {
      expect(route.request().postDataJSON()).toEqual({
        id: "suggest_one",
        version: 1,
      });
      creates++;
      revision++;
      tickets[0].work_id = "work_checkpoint";
      return send({ work_id: "work_checkpoint" });
    }
    return send({ items: [] });
  });
  await page.goto(path);
  await expect(page.getByLabel("Project worker", { exact: true })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Documentation settings" }).click();
  const sheet = page.getByRole("dialog", { name: "Documentation settings" });
  await expect(sheet.getByLabel("Project worker")).toHaveCount(0);
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("button", { name: "Suggest tasks" })).toHaveCount(
    0,
  );
  await page.goto(path + "?view=conversation");
  const draft = page.getByLabel("Message the design assistant");
  await draft.fill("Review the recovery diagram next.");
  const card = page.getByRole("region", { name: "Resume from a checkpoint" });
  await expect(card).toContainText("Verify that completed steps run once.");
  await expect(draft).toHaveValue("Review the recovery diagram next.");
  expect(creates).toBe(0);
  workersAvailable = false;
  await page.reload();
  await expect(card).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Suggest tasks" })).toHaveCount(
    0,
  );
  await draft.fill("Keep this draft.");
  await card.getByRole("button", { name: "Reply", exact: true }).click();
  const response = page.getByRole("textbox", {
    name: "Reply to Resume from a checkpoint",
  });
  await expect(response).toBeFocused();
  await response.fill("Measure recovery time.");
  const sendReply = page.getByRole("button", { name: "Send reply" });
  await sendReply.click();
  await expect(response).toHaveValue("Measure recovery time.");
  await expect(sendReply).toBeEnabled();
  await sendReply.click();
  await expect(
    page.getByRole("region", { name: "Design conversation" }),
  ).toContainText("Measure recovery time.");
  await expect(draft).toHaveValue("Keep this draft.");
  await card.getByRole("button", { name: "Create task", exact: true }).click();
  await expect(page).toHaveURL(/conversations\?view=conversation$/);
  await card.getByRole("link", { name: "Open task in Overview" }).click();
  await expect(page).toHaveURL(/team\?work=work_checkpoint$/);
  await expect(page.getByRole("dialog")).toContainText(
    "Resume from a checkpoint",
  );
  await expect(
    page.getByRole("link", { name: "Open design plan" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Design suggestions/ }),
  ).toHaveCount(0);
  expect(creates).toBe(1);
});

test("teammates switch diagrams independently and edits stay with their view", async ({
  browser,
}) => {
  const ctx = await browser.newContext();
  const project = "project_one";
  const path = "/app/projects/" + project + "/design";
  let revision = 1;
  let overviewTitle = "Overview";
  const overview = "flowchart LR\n Browser --> API";
  const diagrams: { id: string; title: string; source: string }[] = [];
  const notes: {
    id: string;
    diagram_id: string;
    text: string;
    version: number;
  }[] = [];
  const sockets = new Set<import("@playwright/test").WebSocketRoute>();
  let pointedDiagram = "";
  const notify = () => {
    for (const s of sockets)
      s.send(JSON.stringify({ connections: sockets.size }));
  };
  await ctx.routeWebSocket("**/design-room/live*", (socket) => {
    sockets.add(socket);
    notify();
    socket.onClose(() => {
      sockets.delete(socket);
    });
    socket.onMessage((message) => {
      const point = JSON.parse(String(message));
      if (point.point) pointedDiagram = point.diagram_id;
      for (const peer of sockets)
        if (peer !== socket)
          peer.send(
            JSON.stringify({
              laser: { ...point, id: "peer", author: "Alice" },
            }),
          );
    });
  });
  await ctx.route("**/ui-api/**", (route) => {
    const url = new URL(route.request().url());
    const send = (json: unknown) => route.fulfill({ json });
    if (url.pathname === "/ui-api/projects")
      return send({ items: [{ id: project, name: "Diagrams" }] });
    if (url.pathname === "/ui-api/workspaces")
      return send({
        items: [{ id: "ws_one", project_id: project, ready: true }],
      });
    if (url.pathname.endsWith("/design-room")) {
      if (route.request().method() === "POST") {
        const data = route.request().postDataJSON();
        expect(data.revision).toBe(revision);
        if (data.rename_diagram) {
          if (data.diagram_id)
            diagrams.find((d) => d.id === data.diagram_id)!.title =
              data.rename_diagram;
          else overviewTitle = data.rename_diagram;
        } else if (data.new_diagram_title) {
          diagrams.push({
            id: "diagram_checkout",
            title: data.new_diagram_title,
            source: "",
          });
        } else {
          expect(data.diagram_id).toBe("diagram_checkout");
          diagrams[0].source = data.source;
        }
        revision++;
        notify();
        return send({ revision, diagram_id: "diagram_checkout" });
      }
      const changed = url.searchParams.get("after") !== String(revision);
      return send({
        project_id: project,
        revision,
        overview_title: overviewTitle,
        source: changed ? overview : "",
        elements: [],
        diagrams: changed ? diagrams : undefined,
        diagram_notes: notes,
      });
    }
    if (url.pathname.endsWith("/ask")) {
      expect(route.request().postDataJSON().diagram_id).toBe(
        "diagram_checkout",
      );
      diagrams.push({
        id: "diagram_data",
        title: "Orders",
        source: "erDiagram\n CUSTOMER ||--o{ PURCHASE : makes",
      });
      revision++;
      notify();
      return send({ revision, diagram_id: "diagram_data" });
    }
    if (url.pathname.endsWith("/notes")) {
      const data = route.request().postDataJSON();
      expect(data.diagram_id).toBe("diagram_checkout");
      const previous = notes.find((note) => note.id === data.id);
      expect(data.version).toBe(previous?.version ?? 0);
      const version = data.version + 1;
      if (previous) Object.assign(previous, data, { version });
      else notes.push({ ...data, version, author: "Sam" });
      notify();
      return send({ version });
    }
    return send({ items: [] });
  });
  const [alice, bob] = await Promise.all([ctx.newPage(), ctx.newPage()]);
  await Promise.all(
    [alice, bob].map((p) => p.goto(path + "?diagram=overview")),
  );
  const tab = (p: typeof alice, name: string) =>
    p
      .getByRole("navigation", { name: "Documentation pages" })
      .getByRole("link", { name, exact: true });
  const active = (p: typeof alice) =>
    p
      .getByRole("navigation", { name: "Documentation pages" })
      .locator('a[aria-current="page"]');
  await alice.getByRole("button", { name: "Rename diagram" }).click();
  await alice.getByLabel("Diagram name").fill("System map");
  await alice.getByLabel("Diagram name").press("Enter");
  await expect(active(bob)).toHaveText("System map");
  await newWikiItem(alice, "New diagram");
  await alice.getByLabel("Diagram name").fill("Checkout");
  await alice.getByRole("button", { name: "Create diagram" }).click();
  await expect(active(alice)).toHaveText("Checkout");
  await expect(active(bob)).toHaveText("System map");
  await expect(tab(bob, "Checkout")).toHaveCount(1);
  await alice.getByRole("button", { name: "Edit source" }).click();
  await alice
    .getByLabel("Mermaid source")
    .fill("sequenceDiagram\n Browser->>API: Checkout");
  await expect(
    alice.getByRole("button", { name: "Rename diagram" }),
  ).toBeDisabled();
  await alice.getByRole("button", { name: "Publish diagram" }).click();
  await expect(alice.locator("svg.pele-sequence")).toBeVisible();
  await expect(bob.locator("svg.pele-flowchart")).toBeVisible();
  await alice.getByRole("button", { name: "Laser", exact: true }).click();
  await alice.locator(".board-paper").hover({ position: { x: 50, y: 50 } });
  await alice.mouse.down();
  try {
    await expect.poll(() => pointedDiagram).toBe("diagram_checkout");
    await expect(bob.locator(".annotation-laser")).toHaveCount(0);
  } finally {
    await alice.mouse.up();
  }
  await alice.getByRole("button", { name: "Note", exact: true }).click();
  await alice.locator(".board-paper").click({ position: { x: 40, y: 40 } });
  const field = alice.getByRole("textbox", { name: "Board note" });
  await field.fill("Verify checkout");
  await field.press("Enter");
  await expect(field).toHaveCount(0);
  await bob.getByRole("button", { name: "Notes", exact: true }).click();
  await expect(bob.getByText("No notes yet.")).toBeVisible();
  await tab(bob, "Checkout").click();
  await bob.getByRole("button", { name: "Notes", exact: true }).click();
  await expect(
    bob.getByRole("complementary", { name: "Board notes" }),
  ).toContainText("Verify checkout");
  await alice.getByRole("button", { name: "Edit with AI" }).click();
  await alice
    .getByLabel("Message the design assistant")
    .fill("Add a separate order data model");
  await alice.getByRole("button", { name: "Update whiteboard" }).click();
  await expect(active(alice)).toHaveText("Orders");
  await expect(alice.locator("svg.pele-er")).toBeVisible();
  await expect(active(bob)).toHaveText("Checkout");
  await alice.getByRole("button", { name: "Rename diagram" }).click();
  await alice.getByLabel("Diagram name").fill("Order records");
  await alice.getByRole("button", { name: "Save name" }).click();
  await expect(tab(bob, "Order records")).toBeVisible();
  await alice.reload();
  await expect(active(alice)).toHaveText("Order records");
  await tab(alice, "System map").focus();
  await tab(alice, "System map").press("Enter");
  await expect(active(alice)).toBeFocused();
  await expect(alice.locator("svg.pele-flowchart")).toBeVisible();
  await ctx.close();
});

test("old review and Overview suggestion links focus the original conversation card", async ({
  page,
}) => {
  const project = "project_one";
  const room = "/app/projects/" + project + "/design";
  const team = "/app/projects/" + project + "/team";
  const comment = {
    id: "comment_1",
    author: "user_bob",
    text: "Restore the verified checkpoint.",
  };
  const pending = {
    id: "suggest_access",
    title: "Grant project access",
    description: "New members can sign in.",
    section: "Membership",
    comments: [comment],
    version: 3,
  };
  const issued = {
    ...pending,
    id: "suggest_recovery",
    title: "Verify restore",
    work_id: "work_recovery",
  };
  let writes = 0;
  await page.route("**/ui-api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "POST") writes++;
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: { items: [{ id: project, name: "Shared design" }] },
      });
    if (path.endsWith("/members"))
      return route.fulfill({
        json: {
          items: [
            { user_id: "user_bob", email: "bob@example.com", status: "active" },
          ],
        },
      });
    if (path.endsWith("/design-room"))
      return route.fulfill({
        json: {
          project_id: project,
          revision: 4,
          elements: [],
          source: "",
          tickets: [issued, pending],
          turns: [
            {
              revision: 4,
              author: comment.author,
              question: comment.text,
              reply: "",
              reply_to_task: { id: pending.id, title: pending.title },
            },
          ],
        },
      });
    if (path === "/ui-api/board")
      return route.fulfill({
        json: {
          items: [
            {
              id: issued.work_id,
              design_ticket_id: issued.id,
              project_id: project,
              stage: "planned",
              title: issued.title,
              description: "Time the restore.",
              revision: 1,
              work: {
                id: issued.work_id,
                project_id: project,
                state: "planned",
                kind: "software",
                updated_at: "2026-12-01T00:00:00Z",
              },
            },
          ],
        },
      });
    return route.fulfill({ json: { items: [] } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(room + "?view=tickets");
  const conversation =
    "/app/projects/" + project + "/conversations?view=conversation";
  await expect(page).toHaveURL(conversation);
  const feed = page.getByRole("region", { name: "Design conversation" });
  await expect(feed).toContainText(pending.description);
  await expect(feed).toContainText(comment.text);
  await expect(feed).toContainText("bob@example.com");
  const original = page.getByRole("region", { name: pending.title });
  await page.goto(team + "?view=suggestions&proposal=" + pending.id);
  await expect(page).toHaveURL(conversation + "&proposal=" + pending.id);
  await expect(original).toBeFocused();
  await page.goto(room + "?view=report&pane=tickets&proposal=" + issued.id);
  const promoted = page.getByRole("region", { name: issued.title });
  await expect(promoted).toBeFocused();
  await promoted.getByRole("link", { name: "Open task in Overview" }).click();
  await expect(page).toHaveURL(team + "?work=" + issued.work_id);
  const task = page.getByRole("dialog");
  await expect(
    task.getByRole("link", { name: "Open design plan" }),
  ).toHaveAttribute("href", /design\?view=report/);
  await task.getByRole("link", { name: "View in conversation" }).click();
  await expect(promoted).toBeFocused();
  await page.goto(room + "?view=tickets&proposal=suggest_missing");
  await expect(feed.getByRole("status")).toContainText("no longer available");
  expect(writes).toBe(0);
});

test("delete a shared diagram and clear the design plan independently", async ({
  context,
  page,
}) => {
  const room = {
    project_id: "project_one",
    revision: 2,
    report_revision: 1,
    elements: [],
    overview_title: "System context",
    source: "flowchart LR\n Browser --> Gateway",
    diagrams: [
      {
        id: "diagram_detail",
        title: "Recovery",
        source: "flowchart LR\n API --> Storage",
      },
    ],
    report: [
      "# Runbook",
      "",
      "Keep this paragraph.",
      "",
      "```harbormaster-diagram",
      "project_one/diagram_detail",
      "```",
    ].join("\n"),
  };
  await context.route("**/ui-api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/ui-api/projects")
      return route.fulfill({
        json: { items: [{ id: room.project_id, name: "Shared project" }] },
      });
    if (path.endsWith("/delete-diagram")) {
      const input = route.request().postDataJSON();
      if (input.revision !== room.revision)
        return route.fulfill({
          status: 409,
          json: { code: "DESIGN_ROOM_CHANGED" },
        });
      if (input.diagram_id === "overview") {
        room.overview_title = "";
        room.source = "";
      } else {
        expect(input.diagram_id).toBe("diagram_detail");
        room.diagrams = room.diagrams.filter((v) => v.id !== input.diagram_id);
      }
      room.revision++;
      return route.fulfill({ json: { revision: room.revision } });
    }
    if (path.endsWith("/design-room/report")) {
      expect(route.request().postDataJSON()).toEqual({
        base_revision: room.report_revision,
        markdown: "",
      });
      room.report = "";
      room.report_revision++;
      room.revision++;
      return route.fulfill({
        json: {
          revision: room.revision,
          report_revision: room.report_revision,
        },
      });
    }
    if (path.endsWith("/design-room")) return route.fulfill({ json: room });
    return route.fulfill({ json: { items: [] } });
  });
  const url = "/app/projects/project_one/design";
  const bob = await context.newPage();
  for (const tab of [page, bob]) {
    await tab.goto(url);
    await openDiagram(tab, "Recovery");
  }
  await bob.getByRole("button", { name: "Edit source" }).click();
  await bob.getByLabel("Mermaid source").fill("flowchart LR\n API --> Retry");
  const remove = page.getByRole("button", {
    name: "Delete diagram",
    exact: true,
  });
  await remove.click();
  const confirm = page.getByRole("dialog", { name: "Delete “Recovery”?" });
  await confirm.getByRole("button", { name: "Cancel" }).click();
  expect(room.diagrams).toHaveLength(1);
  await remove.click();
  room.revision++;
  await confirm.getByRole("button", { name: "Delete diagram" }).click();
  await expect(confirm.getByText(/The shared version changed/)).toBeVisible();
  expect(room.diagrams).toHaveLength(1);
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await remove.click();
  await confirm.getByRole("button", { name: "Delete diagram" }).click();
  await expect(
    page.getByRole("link", { name: "System context", exact: true }),
  ).toBeVisible();
  await expect(bob.getByText(/A teammate deleted this diagram/)).toBeVisible({
    timeout: 12000,
  });
  await expect(bob.getByLabel("Mermaid source")).toHaveValue(/API --> Retry/);
  await expect(
    bob.getByRole("button", { name: "Publish diagram" }),
  ).toBeDisabled();
  await bob.getByRole("button", { name: "Cancel edit" }).click();
  await expect(page.getByRole("article")).toContainText(
    "This whiteboard diagram is unavailable.",
  );
  await expect(page.getByRole("article")).toContainText("Keep this paragraph.");
  await page.getByRole("button", { name: "Delete design plan" }).click();
  await page
    .getByRole("dialog", { name: "Delete “Runbook”?" })
    .getByRole("button", { name: "Delete design plan" })
    .click();
  await expect(
    page.getByRole("button", { name: "Write document" }),
  ).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(0);
  await openDiagram(page);
  await remove.click();
  await page
    .getByRole("dialog", { name: "Delete “System context”?" })
    .getByRole("button", { name: "Delete diagram" })
    .click();
  await expect(
    page
      .getByRole("navigation", { name: "Documentation pages" })
      .locator('a[href*="diagram="]'),
  ).toHaveCount(0);
  await page.reload();
  await expect(
    page
      .getByRole("navigation", { name: "Documentation pages" })
      .locator('a[href*="diagram="]'),
  ).toHaveCount(0);
  await page
    .locator(".wiki-heading")
    .getByRole("button", { name: "New", exact: true })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "New diagram" }),
  ).toBeEnabled();
});

test("fork an exchange, start a fresh idea and return to a draft", async ({
  page,
}) => {
  const project = "project_threads",
    url = "/app/projects/" + project + "/conversations?view=conversation";
  const main = [
    {
      revision: 1,
      author: "operator",
      question: "Use a queue?",
      reply: "Consider a durable queue.",
    },
    {
      revision: 2,
      author: "operator",
      question: "Use an outbox?",
      reply: "Compare the failure modes.",
    },
  ];
  const threads: {
    id: string;
    title: string;
    parent_id?: string;
    fork_revision: number;
  }[] = [];
  await page.route("**/ui-api/**", (route) => {
    const request = route.request(),
      u = new URL(request.url()),
      path = u.pathname;
    const send = (json: unknown) => route.fulfill({ json });
    if (path === "/ui-api/projects")
      return send({ items: [{ id: project, name: "Team design" }] });
    if (path.endsWith("/threads")) {
      const thread = request.postDataJSON();
      expect(thread.id).toBeTruthy();
      threads.push({ ...thread, title: thread.title || "New thread" });
      return send(thread);
    }
    if (path.endsWith("/rename-thread")) {
      const input = request.postDataJSON();
      const target = threads.find((t) => t.id === input.id)!;
      expect(target.title).toBe(input.previous_title);
      target.title = input.title;
      return send(input.title);
    }
    if (path.endsWith("/design-room")) {
      const thread = threads.find((t) => t.id === u.searchParams.get("thread"));
      return send({
        project_id: project,
        revision: 2 + threads.length,
        elements: [],
        source: "",
        threads,
        turns: thread
          ? main.filter((t) => t.revision <= thread.fork_revision)
          : main,
      });
    }
    return send({ items: [] });
  });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(url);
  const list = page.getByRole("navigation", { name: "Conversation threads" });
  const feed = page.getByRole("region", { name: "Design conversation" });
  const input = page.getByRole("textbox", {
    name: "Message the design assistant",
  });
  await input.fill("Keep this main-thread draft");
  const collapse = page.getByRole("button", {
    name: "Hide thread panel",
  });
  const expand = page.getByRole("button", { name: "Show thread panel" });
  const resize = page.getByRole("separator", { name: "Resize thread list" });
  await resize.press("Home");
  await expect(resize).toHaveAttribute("aria-valuenow", "200");
  const rail = page.getByRole("complementary", { name: "Thread panel" });
  const widthWithSidebar = (await feed.boundingBox())!.width;
  await collapse.press("Enter");
  await expect(expand).toBeFocused();
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expect(list).toBeHidden();
  await expect(rail).toHaveCSS("width", "48px");
  const mainShortcut = rail.getByRole("link", { name: /^Main conversation/ });
  await mainShortcut.hover();
  await expect(page.getByRole("tooltip")).toContainText("Main conversation");
  await expect
    .poll(async () => (await feed.boundingBox())!.width)
    .toBeGreaterThan(widthWithSidebar);
  await expect(input).toHaveValue("Keep this main-thread draft");
  await feed
    .getByRole("button", { name: "Fork from here" })
    .first()
    .press("Enter");
  await expect(
    page.getByRole("heading", { name: "Use a queue?", exact: true }),
  ).toBeVisible();
  await expect(input).toBeFocused();
  await expect(feed).toContainText("Consider a durable queue.");
  await expect(feed).not.toContainText("Compare the failure modes.");
  await expect(input).toBeEmpty();
  await expect(list).toBeHidden();
  await expand.press("Space");
  await expect(collapse).toHaveAttribute("aria-expanded", "true");
  await expect(list).toBeVisible();
  await page.getByRole("button", { name: "Rename thread" }).click();
  await page
    .getByRole("textbox", { name: "Thread name" })
    .fill("Queue alternative");
  await page.getByRole("textbox", { name: "Thread name" }).press("Enter");
  const branch = list.getByRole("link", { name: "Queue alternative" });
  await expect(branch).toHaveAttribute("aria-current", "page");
  await expect(branch).toHaveAccessibleDescription("Fork of Main conversation");
  const search = list.getByRole("searchbox", { name: "Search threads" });
  await search.fill("alternative");
  await collapse.click();
  await expand.click();
  await expect(search).toHaveValue("alternative");
  await expect(list.locator("a.conversation-work-item")).toHaveCount(1);
  await search.fill("no match");
  await expect(list.getByRole("status")).toHaveText("No matching threads");
  await search.fill("");
  await list.getByRole("link", { name: /^Main conversation/ }).click();
  await expect(input).toHaveValue("Keep this main-thread draft");
  const originalList = await list.elementHandle();
  const originalNavigation = await page
    .getByRole("navigation", { name: "Project navigation" })
    .elementHandle();
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.route(
    "**/design-room?thread=*",
    async (route) => {
      await gate;
      await route.fallback();
    },
    { times: 1 },
  );
  try {
    await search.fill("alternative");
    await branch.click();
    await expect(page.getByText("Opening conversation…")).toBeVisible();
    await expect(search).toHaveValue("alternative");
    expect(await originalList!.evaluate((node) => node.isConnected)).toBe(true);
    expect(await originalNavigation!.evaluate((node) => node.isConnected)).toBe(
      true,
    );
  } finally {
    resume();
  }
  await expect(feed).toContainText("Consider a durable queue.");
  expect(await originalList!.evaluate((node) => node.isConnected)).toBe(true);
  await search.fill("");
  await collapse.click();
  await page.reload();
  await expect(expand).toBeVisible();
  await expect(list).toBeHidden();
  await mainShortcut.click();
  await expect(feed).toContainText("Compare the failure modes.");
  await rail.getByRole("link", { name: "Queue alternative" }).click();
  await expect(feed).not.toContainText("Compare the failure modes.");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(expand).toBeHidden();
  const phoneSwitch = page
    .locator(".thread-mobile-bar")
    .getByRole("button", { name: "Switch thread" });
  await expect(phoneSwitch).toHaveCSS("height", "34px");
  await phoneSwitch.click();
  await expect(branch).toHaveAttribute("aria-current", "page");
  await list.getByRole("button", { name: "New thread" }).click();
  await expect(
    feed.getByRole("heading", { name: "What are we designing?" }),
  ).toBeVisible();
  await expect(input).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await input.fill("Fresh draft");
  await page.getByRole("button", { name: "Switch thread" }).click();
  await list.getByRole("link", { name: /^Main conversation/ }).click();
  await expect(feed).toContainText("Compare the failure modes.");
  await page.getByRole("button", { name: "Switch thread" }).click();
  await list.getByRole("link", { name: "New thread" }).click();
  await expect(input).toHaveValue("Fresh draft");
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(
    rail.getByRole("button", { name: "Switch thread" }),
  ).toBeVisible();
  await expect(rail.getByRole("link", { name: "New thread" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await page.setViewportSize({ width: 1600, height: 1000 });
  await expect(expand).toBeVisible();
  await expect(list).toBeHidden();
});

test("archive, restore and delete a design thread while retaining its fork", async ({
  page,
}) => {
  const project = "design_thread_actions";
  const url = "/app/projects/" + project + "/conversations?view=conversation";
  const threads = [
    {
      id: "queue",
      title: "Queue design",
      archived: false,
      parent_id: "",
      fork_revision: 0,
    },
    {
      id: "retry",
      title: "Retry strategy",
      archived: false,
      parent_id: "queue",
      fork_revision: 1,
    },
  ];
  const turn = {
    revision: 1,
    author: "operator",
    question: "Where should retries run?",
    reply: "In the queue worker.",
  };
  let revision = 5;
  await page.route("**/ui-api/**", (route) => {
    const req = route.request(),
      u = new URL(req.url());
    const send = (json: unknown) => route.fulfill({ json });
    if (u.pathname === "/ui-api/projects")
      return send({ items: [{ id: project, name: "Design test" }] });
    if (u.pathname.endsWith("/thread-state")) {
      const input = req.postDataJSON();
      expect(input.id).toBe("queue");
      expect(input.revision).toBe(revision);
      if (input.state === "deleted")
        threads.splice(
          threads.findIndex((t) => t.id === input.id),
          1,
        );
      else threads[0].archived = input.state === "archived";
      return send({ revision: ++revision });
    }
    if (u.pathname.endsWith("/design-room")) {
      const id = u.searchParams.get("thread");
      if (id && !threads.some((t) => t.id === id))
        return route.fulfill({ status: 404, json: { error: "NOT_FOUND" } });
      return send({
        project_id: project,
        revision,
        elements: [],
        source: "",
        threads,
        turns: id ? [turn] : [],
      });
    }
    return send({ items: [] });
  });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(url + "&thread=retry");
  const list = page.getByRole("navigation", { name: "Conversation threads" });
  const filter = list.getByRole("button", { name: /Filter threads by status/ });
  const option = (name: string) =>
    page.getByRole("menuitemradio", { name, exact: true });
  const chooseFilter = async (name: string) => {
    await filter.click();
    await option(name).click();
  };
  const background = list.getByRole("link", { name: /^Queue design/ });
  const archive = list.getByRole("button", { name: "Archive Queue design" });
  const restore = list.getByRole("button", { name: "Restore Queue design" });
  const input = page.getByRole("textbox", {
    name: "Message the design assistant",
  });
  await input.fill("Keep my retry draft");
  await expect(archive).toHaveCSS("opacity", "0");
  await background.hover();
  await expect(archive).toHaveCSS("opacity", "1");
  await archive.click();
  await expect(background).toHaveCount(0);
  await expect(filter).toHaveText("Active threads");
  await expect(page).toHaveURL(/thread=retry/);
  await expect(input).toHaveValue("Keep my retry draft");
  await filter.press("Enter");
  await expect(option("Active threads")).toBeChecked();
  await expect(option("Active threads").locator("svg")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(filter).toBeFocused();
  await filter.press("ArrowDown");
  await option("Active threads").press("ArrowDown");
  await expect(option("Archived threads")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(filter).toHaveText("Archived threads");
  await background.focus();
  await page.keyboard.press("Tab");
  await expect(restore).toBeFocused();
  await expect(restore).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await expect(restore).toHaveCount(0);
  await expect(filter).toBeFocused();
  await chooseFilter("Active threads");
  await page.getByRole("button", { name: "Hide thread panel" }).click();
  const rail = page.getByRole("complementary", { name: "Thread panel" });
  await rail.getByRole("link", { name: /^Queue design/ }).hover();
  await expect(
    rail.getByRole("button", { name: /^(Archive|Restore) / }),
  ).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Switch thread" }).click();
  await background.hover();
  await archive.click();
  await expect(background).toHaveCount(0);
  await chooseFilter("Archived threads");
  await background.hover();
  await restore.click();
  await expect(page.getByRole("dialog", { name: "Threads" })).toBeVisible();
  await expect(restore).toHaveCount(0);
  await chooseFilter("Active threads");
  await background.click();
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.getByRole("button", { name: "Show thread panel" }).click();
  const remove = list.getByRole("button", {
    name: "Delete thread: Queue design",
  });
  await background.hover();
  await archive.click();
  await expect(filter).toHaveText("Archived threads");
  await expect(list.locator("a.conversation-work-item")).toHaveCount(1);
  await page.reload();
  await expect(filter).toHaveText("Archived threads");
  await chooseFilter("Active threads");
  await expect(list.getByRole("link", { name: /^Queue design/ })).toHaveCount(
    0,
  );
  const fork = list.getByRole("link", { name: "Retry strategy" });
  await expect(fork).toHaveAccessibleDescription("Fork of Queue design");
  await chooseFilter("Archived threads");
  await background.hover();
  await restore.click();
  await expect(
    list.getByRole("link", { name: /^Queue design/ }),
  ).toHaveAttribute("aria-current", "page");
  await remove.click();
  const dialog = page.getByRole("dialog", { name: "Delete “Queue design”?" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(threads).toHaveLength(2);
  await remove.click();
  await dialog.getByRole("button", { name: "Delete thread" }).click();
  await expect(
    page.getByRole("heading", { name: "Main conversation", exact: true }),
  ).toBeVisible();
  await expect(list.getByRole("link", { name: /^Queue design/ })).toHaveCount(
    0,
  );
  await expect(fork).toHaveAccessibleDescription("Fork of a deleted thread");
  await fork.click();
  await expect(
    page.getByRole("region", { name: "Design conversation" }),
  ).toContainText("In the queue worker.");
  await page.goto(url + "&thread=queue");
  await expect(
    page.getByRole("link", { name: "Open main conversation" }),
  ).toBeVisible();
});

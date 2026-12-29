import { expect, test, type Page } from "@playwright/test";
import type { BoardNote } from "../src/features/design-room/room-sync";
import catalog from "../../internal/designroom/design_formats.json" with { type: "json" };

async function editExample(page: Page, label: string) {
  const example = catalog.find((format) => format.label === label);
  if (!example) throw new Error("Unknown diagram example: " + label);
  await page.getByRole("button", { name: "Edit source" }).click();
  await page.getByLabel("Mermaid source").fill(example.lines.join("\n"));
}
test.beforeEach(async ({ page }) => {
  let source = "",
    revision = 0;
  const notes = new Map<string, BoardNote>();
  await page.routeWebSocket("**/design-room/live*", (socket) =>
    socket.send(JSON.stringify({ connections: 1 })),
  );
  await page.route("**/ui-api/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/projects"))
      return route.fulfill({
        json: { items: [{ id: "project_one", name: "Review" }] },
      });
    if (url.pathname.endsWith("/design-room/notes")) {
      const change = route.request().postDataJSON();
      expect(change.version).toBe(notes.get(change.id)?.version ?? 0);
      if (change.remove) notes.delete(change.id);
      else
        notes.set(change.id, {
          ...notes.get(change.id),
          ...change,
          version: change.version + 1,
          author: "Sam",
        });
      return route.fulfill({ json: { version: change.version + 1 } });
    }
    if (url.pathname.endsWith("/design-room")) {
      if (route.request().method() === "POST") {
        const edit = route.request().postDataJSON();
        expect(edit.revision).toBe(revision);
        source = edit.source;
        revision++;
        return route.fulfill({ json: { revision } });
      }
      return route.fulfill({
        json: {
          project_id: "project_one",
          revision,
          source,
          elements: [],
          notes: [...notes.values()],
        },
      });
    }
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/app/projects/project_one/design?diagram=overview");
});
async function choosePreset(page: Page, label: string, preset: string) {
  await page.getByRole("button", { name: label, exact: true }).click();
  const palette = page.getByRole("dialog", { name: label + " palette" });
  await palette.getByRole("button", { name: preset, exact: true }).click();
  await palette.getByRole("slider", { name: "Hue" }).press("Escape");
}
test("the notes sidebar opens, recolors and switches notes without losing edits", async ({
  page,
}) => {
  const board = page.getByRole("region", { name: "Shared whiteboard" });
  const sidebar = board.getByRole("complementary", { name: "Board notes" });
  const canvas = board.locator(".board-paper");
  const field = canvas.getByRole("textbox", { name: "Board note" });
  const toggle = board.getByRole("button", { name: "Notes", exact: true });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(sidebar).toHaveCount(0);
  await toggle.click();
  await expect(sidebar.getByText("No notes yet.")).toBeVisible();
  await board.getByRole("button", { name: "Note", exact: true }).click();
  await choosePreset(page, "Your board color", "Blue");
  await canvas.click({ position: { x: 45, y: 50 } });
  await expect(
    board.getByRole("button", { name: "Note color", exact: true }),
  ).toHaveAccessibleDescription("Current color: Blue");
  await field.fill("Review scheduling");
  await field.press("Enter");
  const first = sidebar.getByRole("button", { name: /Review scheduling.*Sam/ });
  await expect(first).toBeVisible();
  await expect(first.locator(".note-list-dot")).toHaveCSS(
    "background-color",
    "rgb(128, 185, 223)",
  );
  await board.getByRole("button", { name: "Note", exact: true }).click();
  await canvas.click({ position: { x: 12, y: 120 } });
  await field.fill("Approve the change");
  await field.press("Enter");
  await expect(sidebar.getByRole("listitem")).toHaveCount(2);
  await first.click();
  const color = board.getByLabel("Note color", { exact: true });
  await choosePreset(page, "Note color", "Violet");
  await expect(field).toHaveValue("Review scheduling");
  await field.fill("Review scheduling with the team");
  await sidebar.getByRole("button", { name: /Approve the change/ }).click();
  await expect(field).toHaveValue("Approve the change");
  await expect(color).toHaveAccessibleDescription("Current color: Blue");
  await field.press("Escape");
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(first).toContainText("Review scheduling with the team");
  await expect(first.locator(".note-list-dot")).toHaveCSS(
    "background-color",
    "rgb(170, 146, 215)",
  );
  await page.setViewportSize({ width: 390, height: 850 });
  await toggle.click();
  await expect(sidebar).toHaveCount(0);
  await toggle.click();
  await first.click();
  await expect(field).toBeFocused();
  await expect(color).toHaveAccessibleDescription("Current color: Violet");
  await canvas.getByRole("button", { name: "Delete note" }).click();
  await expect(first).toHaveCount(0);
  await expect(sidebar.getByRole("listitem")).toHaveCount(1);
});

test("a blank note stays on the board and can be filled in or cleared later", async ({
  page,
}) => {
  const canvas = page.locator(".board-paper");
  const field = canvas.getByRole("textbox", { name: "Board note" });
  const blank = canvas.getByRole("button", { name: "Open note: Blank note" });
  await page.getByRole("button", { name: "Note", exact: true }).click();
  await canvas.click({ position: { x: 45, y: 50 } });
  await expect(field).toBeFocused();
  await canvas.click({ position: { x: 12, y: 150 } });
  await expect(field).toHaveCount(0);
  await page.reload();
  await expect(blank).toBeVisible();
  await page.getByRole("button", { name: "Notes", exact: true }).click();
  await page
    .getByRole("complementary", { name: "Board notes" })
    .getByRole("button", { name: /Blank note/ })
    .click();
  await expect(field).toHaveValue("");
  await field.fill("Follow up");
  await field.press("Enter");
  await canvas.getByRole("button", { name: "Open note: Follow up" }).click();
  await field.fill("");
  await field.press("Enter");
  await expect(field).toHaveCount(0);
  await page.reload();
  await blank.click();
  await expect(field).toHaveValue("");
  await canvas.getByRole("button", { name: "Delete note" }).click();
  await expect(blank).toHaveCount(0);
});

test("the note palette offers presets and a single hue slider and saves the chosen color", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 850 });
  const board = page.getByRole("region", { name: "Shared whiteboard" });
  const field = board.getByRole("textbox", { name: "Board note" });
  const color = board.getByLabel("Note color", { exact: true });
  const swatch = color.locator('[data-part="swatch"]');
  const palette = page.getByRole("dialog", { name: "Note color palette" });
  await board.getByRole("button", { name: "Note", exact: true }).click();
  await board.locator(".board-paper").click({ position: { x: 45, y: 45 } });
  await field.fill("Review the boundary");
  await expect(
    board.getByRole("button", { name: "Delete note" }),
  ).toBeVisible();
  await expect(color).toHaveText("");
  await expect(board.locator(".annotation-tools input:visible")).toHaveCount(0);
  await color.press("Enter");
  const hue = palette.getByRole("slider", { name: "Hue" });
  await expect(hue).toBeFocused();
  await expect(palette.getByRole("slider")).toHaveCount(1);
  await expect(
    palette.getByRole("group", { name: "Preset colors" }).getByRole("button"),
  ).toHaveCount(6);
  await expect(palette).toBeInViewport({ ratio: 1 });
  const mint = palette.getByRole("button", { name: "Mint" });
  await mint.click();
  await expect(mint).toHaveAttribute("aria-pressed", "true");
  await expect(swatch).toHaveCSS("background-color", "rgb(131, 199, 171)");
  await hue.press("ArrowRight");
  await expect(swatch).not.toHaveCSS("background-color", "rgb(131, 199, 171)");
  const chosen = await swatch.evaluate(
    (el) => getComputedStyle(el).backgroundColor,
  );
  await hue.press("Escape");
  await expect(palette).toBeHidden();
  await expect(color).toBeFocused();
  await expect(field).toHaveValue("Review the boundary");
  await field.press("Enter");
  await expect(field).toHaveCount(0);
  await page.reload();
  await board.getByRole("button", { name: "Notes", exact: true }).click();
  const listed = board
    .getByRole("complementary", { name: "Board notes" })
    .getByRole("button", { name: /Review the boundary/ });
  await listed.click();
  await expect(swatch).toHaveCSS("background-color", chosen);
});

test("notes and shared pointers use the same personal color across tools and reloads", async ({
  page,
}) => {
  await page.routeWebSocket("**/design-room/live*", (socket) => {
    socket.send(JSON.stringify({ connections: 2 }));
    socket.onMessage((message) => {
      const { point, color } = JSON.parse(String(message));
      socket.send(
        JSON.stringify({ laser: { id: "peer", author: "Sam", point, color } }),
      );
    });
  });
  await page.reload();
  const board = page.getByRole("region", { name: "Shared whiteboard" });
  await choosePreset(page, "Your board color", "Rose");
  await board.getByRole("button", { name: "Laser", exact: true }).click();
  const laserColor = board.getByLabel("Your board color", { exact: true });
  await expect(laserColor.locator('[data-part="swatch"]')).toHaveCSS(
    "background-color",
    "rgb(220, 135, 173)",
  );
  await laserColor.click();
  const palette = page.getByRole("dialog", {
    name: "Your board color palette",
  });
  await palette.getByRole("button", { name: "Blue" }).click();
  await palette.getByRole("slider", { name: "Hue" }).press("Escape");
  await expect(laserColor).toHaveAccessibleDescription("Current color: Blue");
  const paper = board.locator(".board-paper");
  await paper.hover({ position: { x: 40, y: 40 } });
  await page.mouse.down();
  try {
    for (const local of [true, false]) {
      await expect(
        paper.locator(`.annotation-laser[data-local="${local}"]`),
      ).toHaveCSS("background-color", "rgb(128, 185, 223)");
    }
  } finally {
    await page.mouse.up();
  }
  await expect(paper.locator(".annotation-laser")).toHaveCount(0);
  await board.getByRole("button", { name: "Note", exact: true }).click();
  await expect(
    board.getByLabel("Your board color"),
  ).toHaveAccessibleDescription("Current color: Blue");
  await board.getByRole("button", { name: "Laser", exact: true }).click();
  await page.reload();
  await expect(laserColor).toHaveAccessibleDescription("Current color: Blue");
  await board.getByRole("button", { name: "Note", exact: true }).click();
  const created = page.waitForRequest((r) =>
    r.url().endsWith("/design-room/notes"),
  );
  await paper.click({ position: { x: 45, y: 50 } });
  expect((await created).postDataJSON().color).toBe("#80b9df");
});

test("signed-in teammates get stable starting colors and separate overrides", async ({
  page,
}) => {
  let id = "alice";
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      json: {
        status: "authenticated",
        user: { id, name: id, email: id + "@example.com" },
      },
    }),
  );
  const picker = page.getByRole("button", { name: "Your board color" });
  const swatch = picker.locator('[data-part="swatch"]');
  const color = () =>
    swatch.evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.reload();
  const alice = await color();
  await choosePreset(page, "Your board color", "Violet");
  id = "bob";
  await page.reload();
  const bob = await color();
  expect(bob).not.toBe(alice);
  expect(bob).not.toBe("rgb(170, 146, 215)");
  await page.reload();
  expect(await color()).toBe(bob);
  id = "alice";
  await page.reload();
  await expect(picker).toHaveAccessibleDescription("Current color: Violet");
});

test("the note editor opens at the clicked point and fits inside the canvas at the edges", async ({
  page,
}) => {
  const canvas = page.locator(".board-paper");
  const editor = canvas.locator("form");
  for (const [width, x, y] of [
    [1280, 90, 55],
    [1280, -8, -8],
    [390, 8, 21],
    [390, -8, -8],
  ]) {
    await page.setViewportSize({ width, height: 860 });
    await page.getByRole("button", { name: "Note", exact: true }).click();
    await canvas.scrollIntoViewIfNeeded();
    const board = (await canvas.boundingBox())!;
    const position = {
      x: x < 0 ? board.width + x : x,
      y: y < 0 ? board.height + y : y,
    };
    await canvas.click({ position });
    await expect(editor.getByRole("textbox")).toBeFocused();
    const box = (await editor.boundingBox())!;
    const cornerX = x < 0 ? box.x + box.width : box.x;
    const cornerY = y < 0 ? box.y + box.height : box.y;
    expect(Math.abs(cornerX - (board.x + position.x))).toBeLessThan(2);
    expect(Math.abs(cornerY - (board.y + position.y))).toBeLessThan(2);
    await editor.getByRole("button", { name: "Delete note" }).click();
    await expect(editor).toHaveCount(0);
  }
});
test("pinning feedback to a component works without a worker and survives reload", async ({
  page,
}) => {
  const board = page.getByRole("region", { name: "Shared whiteboard" });
  await expect(
    page.getByRole("button", { name: /^(Post to team|Send message)$/i }),
  ).toHaveCount(0);
  await editExample(page, "C4 component");
  await board.getByRole("button", { name: "Publish diagram" }).click();
  const component = board.locator(".pele-c4-component[data-id=decisions]");
  await board.getByRole("button", { name: "Note", exact: true }).click();
  await component.focus();
  const sent = page.waitForRequest((r) =>
    r.url().endsWith("/design-room/notes"),
  );
  await component.press("Enter");
  const field = board.getByRole("textbox", { name: "Board note" });
  await expect(field).toBeFocused();
  const deleteNote = board.getByRole("button", {
    name: "Delete note",
    exact: true,
  });

  await field.fill("Who can approve a decision?");
  expect((await sent).postDataJSON().point).toMatchObject({
    anchor: "decisions",
    u: 0.5,
    v: 0.5,
  });
  await expect(field).toBeFocused();
  await expect(deleteNote).toBeVisible();
  await expect(
    board
      .locator(".annotation-editor")
      .getByRole("button", { name: /save|cancel/i }),
  ).toHaveCount(0);
  await page
    .getByRole("heading", { level: 1, name: "Documentation", exact: true })
    .click();
  await expect(field).toHaveCount(0);
  await page.reload();
  const pin = board.getByRole("button", {
    name: "Open note: Who can approve a decision?",
  });
  await expect(pin).toBeVisible();
  await pin.click();
  await expect(field).toHaveValue("Who can approve a decision?");
  await expect(deleteNote).toHaveText("");
  await expect(deleteNote.locator("svg")).toBeVisible();
  await deleteNote.focus();
  await deleteNote.press("Enter");
  await expect(pin).toHaveCount(0);
  await expect(page.getByText(/Revision 1$/)).toBeHidden();
  await page.getByRole("button", { name: "Documentation settings" }).click();
  await expect(page.getByRole("dialog").getByRole("status")).toContainText(
    "Revision 1",
  );
});
test("the same note keeps its paper, wrapping and position across autosave and editing", async ({
  page,
}) => {
  const board = page.locator(".board-paper");
  const paper = board.locator(".sketch-note");
  const card = board.locator(".annotation-sticky");
  const field = board.getByRole("textbox", { name: "Board note" });
  const geometry = () =>
    paper.evaluate((el) => {
      const text =
        el.querySelector("textarea") ?? el.querySelector("button span")!;
      const rect = el.getBoundingClientRect(),
        ink = text.getBoundingClientRect();
      const style = getComputedStyle(text);
      return {
        box: [rect.x, rect.y, rect.width, rect.height].map(Math.round),
        text: [ink.x, ink.y, ink.width, ink.height].map(Math.round),
        font: [style.fontFamily, style.fontSize, style.lineHeight],
      };
    });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 860 });
    await page.getByRole("button", { name: "Note", exact: true }).click();
    await board.scrollIntoViewIfNeeded();
    const box = (await board.boundingBox())!;
    const position = { x: box.width - 9, y: box.height - 8 };
    await board.click({ position });
    // ResizeObserver repositions the paper after the note font or text changes.
    const expectAnchored = async () => {
      await expect
        .poll(async () => {
          const rect = (await paper.boundingBox())!;
          return Math.max(
            Math.abs(rect.x + rect.width - (box.x + position.x)),
            Math.abs(rect.y + rect.height - (box.y + position.y)),
          );
        })
        .toBeLessThan(2);
    };
    await expectAnchored();
    const value =
      "Review the request\nwith the scheduling team before assigning a carer.";
    await field.fill(value);
    await expect(
      board.getByRole("button", { name: "Delete note" }),
    ).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => {}));
    await expectAnchored();
    const editing = await geometry();
    await field.press("Enter");
    await expect(card).toBeVisible();
    expect(await geometry()).toEqual(editing);
    await card.click();
    await expect(field).toBeFocused();
    expect(await geometry()).toEqual(editing);
    await field.fill("Agreed");
    await expectAnchored();
    const short = await geometry();
    await field.press("Enter");
    await expect(card).toBeVisible();
    expect(await geometry()).toEqual(short);
    await page.reload();
    await expect(card).toHaveText("Agreed");
    // Scroll position may reset on reload. Compare the paper on screen before and after reopening it.
    await card.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready.then(() => {}));
    const reopened = await geometry();
    await card.click();
    await expect(field).toHaveValue("Agreed");
    expect(await geometry()).toEqual(reopened);
    await board.getByRole("button", { name: "Delete note" }).click();
    await expect(paper).toHaveCount(0);
  }
});
test("the note and its arrowhead can be moved independently and reopened", async ({
  page,
}) => {
  const board = page.getByRole("region", { name: "Shared whiteboard" });
  await editExample(page, "Flowchart");
  await board.getByRole("button", { name: "Publish diagram" }).click();
  const canvas = board.locator(".board-paper");
  await board.getByRole("button", { name: "Note", exact: true }).click();
  const component = canvas.locator(".pele-node[data-id]").first();
  await component.scrollIntoViewIfNeeded();
  const node = (await component.boundingBox())!,
    paper = (await canvas.boundingBox())!;
  const tip = { x: node.x + node.width / 2, y: node.y + node.height / 2 };
  await page.mouse.move(paper.x + paper.width - 65, tip.y);
  await page.mouse.down();
  await page.mouse.move(tip.x, tip.y, { steps: 6 });
  await expect(canvas.locator(".sketch-arrow path").first()).toBeVisible();
  const write = () =>
    page.waitForRequest((r) => r.url().endsWith("/design-room/notes"));
  const created = write();
  await page.mouse.up();
  const text = "Where does validation run?";
  const field = board.getByRole("textbox", { name: "Board note" });
  await field.fill(text);
  await field.press("Enter");
  const note = (await created).postDataJSON();
  expect(note.point.anchor).toBe(await component.getAttribute("data-id"));
  expect(note.label_point).toBeDefined();
  const card = board.getByRole("button", { name: "Open note: " + text });
  await expect(card).toBeVisible();
  const arrow = canvas.locator(".sketch-arrow path").first();
  async function endpoint() {
    return arrow.evaluate((path: SVGPathElement) => {
      const tip = path.getPointAtLength(path.getTotalLength());
      return [tip.x, tip.y];
    });
  }
  const original = await endpoint();
  const moved = write();
  await card.focus();
  await card.press("ArrowUp");
  const move = (await moved).postDataJSON();
  expect(move.label_point).not.toEqual(note.label_point);
  expect(move.point).toBeUndefined();
  expect(move.version).toBe(2);
  await page.reload();
  await expect(card).toBeVisible();
  const [x, y] = await endpoint();
  expect(Math.hypot(x - original[0], y - original[1])).toBeLessThan(1);
  const handle = board.getByRole("button", { name: "Move arrow tip: " + text });
  const destination = canvas.locator(".pele-node[data-id]").nth(1);
  await handle.scrollIntoViewIfNeeded();
  const start = (await handle.boundingBox())!,
    end = (await destination.boundingBox())!;
  const retargeted = write();
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, {
    steps: 8,
  });
  await page.mouse.up();
  const patch = (await retargeted).postDataJSON();
  expect(patch.point.anchor).toBe(await destination.getAttribute("data-id"));
  expect(patch.label_point).toBeUndefined();
  expect(patch.text).toBeUndefined();
  expect(patch.version).toBe(3);
  await page.reload();
  await expect(handle).toBeVisible();
  const after = (await handle.boundingBox())!,
    target = (await destination.boundingBox())!;
  expect(
    Math.abs(after.x + after.width / 2 - target.x - target.width / 2),
  ).toBeLessThan(2);
  expect(
    Math.abs(after.y + after.height / 2 - target.y - target.height / 2),
  ).toBeLessThan(2);
  const nudged = write();
  await handle.press("ArrowDown");
  expect((await nudged).postDataJSON().point).not.toEqual(patch.point);
  await expect(field).toHaveCount(0);
  await card.click();
  await expect(field).toHaveValue(text);
});
test("finishing during autosave keeps the latest text in a single note", async ({
  page,
}) => {
  const board = page.getByRole("region", { name: "Shared whiteboard" });
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/design-room/notes", async (route) => {
    if (route.request().postDataJSON().version === 0) await pending;
    await route.fallback();
  });
  await board.getByRole("button", { name: "Note", exact: true }).click();
  const write = () =>
    page.waitForRequest((r) => r.url().endsWith("/design-room/notes"));
  const first = write();
  await board.locator(".board-paper").click({ position: { x: 80, y: 60 } });
  const field = board.getByRole("textbox", { name: "Board note" });
  await field.fill("First idea");
  const created = (await first).postDataJSON();
  const second = write();
  try {
    await field.fill("First idea, revised by the team");
    await field.press("Enter");
  } finally {
    release();
  }
  expect((await second).postDataJSON()).toEqual({
    id: created.id,
    version: 1,
    text: "First idea, revised by the team",
  });
  await expect(field).toHaveCount(0);
  await page.reload();
  await expect(board.locator(".annotation-sticky")).toHaveText([
    "First idea, revised by the team",
  ]);
});
test("a team member repairs an invalid XY chart and publishes it", async ({
  page,
}) => {
  await editExample(page, "XY chart");
  const editor = page.getByLabel("Mermaid source");
  const chart = await editor.inputValue();
  await editor.fill("bogus diagram");
  await page.getByRole("button", { name: "Publish diagram" }).click();
  await expect(
    page.getByText(/No diagram type detected/i).first(),
  ).toBeVisible();
  await editor.fill(chart);
  await page.getByRole("button", { name: "Publish diagram" }).click();
  await expect(editor).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".board-svg svg").first()).toBeVisible();
  await expect(page.locator(".board-svg svg.pele-xychart")).toBeVisible();
});

test("a C4 diagram renders editable components and a selectable container boundary", async ({
  page,
}) => {
  await editExample(page, "C4 component");
  const board = page.getByRole("region", { name: "Shared whiteboard" });
  await expect(board.getByLabel("Mermaid source")).toHaveValue(
    /^C4Component\n/,
  );
  await expect(
    board.locator(".pele-c4-component[data-id=decisions]"),
  ).toBeVisible();
  const boundary = board.locator(".pele-c4-boundary[data-id=api]");
  await boundary.focus();
  await boundary.press("Enter");
  await expect(board.getByText("Discussion focus · api")).toBeVisible();
});

test("every supported diagram example can be previewed, published and reopened", async ({
  page,
}) => {
  test.setTimeout(60000);
  const board = page.getByRole("region", { name: "Shared whiteboard" });
  await expect(board.getByLabel("Diagram template")).toHaveCount(0);
  for (const [label, family] of Object.entries({
    Block: "block",
    "C4 component": "c4",
    "Entity relationship": "er",
    "Event modeling": "eventmodeling",
    Flowchart: "flowchart",
    Packet: "packet",
    Requirement: "requirement",
    Sequence: "sequence",
    State: "state",
    Timeline: "timeline",
    Agentflow: "agentflow",
    Architecture: "architecture",
    Railroad: "railroad",
    Swimlane: "swimlane",
    "XY chart": "xychart",
  })) {
    await test.step(label, async () => {
      await editExample(page, label);
      const source = await board.getByLabel("Mermaid source").inputValue();
      const svg = board.locator("svg.pele-" + family);
      await expect(svg).toBeVisible();
      await board.getByRole("button", { name: "Publish diagram" }).click();
      await expect(board.getByLabel("Mermaid source")).toHaveCount(0);
      await expect(board.getByLabel("Diagram template")).toHaveCount(0);
      await page.reload();
      await expect(svg).toBeVisible();
      if (family !== "xychart") {
        const item = svg.locator('[role="button"][data-id]').first();
        const id = await item.getAttribute("data-id");
        await item.focus();
        await item.press("Enter");
        await expect(
          board.getByText("Discussion focus · " + id, { exact: true }),
        ).toBeVisible();
      }
      await board.getByRole("button", { name: "Edit source" }).click();
      await expect(board.getByLabel("Mermaid source")).toHaveValue(source);
      await board.getByRole("button", { name: "Cancel edit" }).click();
    });
  }
});

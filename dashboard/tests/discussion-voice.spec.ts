import { mockSpeech } from "./voice-fixture";
import { test, expect } from "@playwright/test";
import { openDiagram } from "./design-room-view";

test.beforeEach(async ({ page }) => {
  await page.routeWebSocket("**/design-room/live*", (socket) =>
    socket.send(JSON.stringify({ connections: 1 })),
  );
  let revision = 1;
  const turns = [{ revision, question: "Earlier", reply: "Earlier reply" }];
  await page.route("**/ui-api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const send = (json: unknown) => route.fulfill({ json });
    if (path === "/ui-api/projects")
      return send({ items: [{ id: "project_one", name: "Meeting" }] });
    if (path === "/ui-api/workspaces")
      return send({
        items: [{ id: "ws_one", project_id: "project_one", ready: true }],
      });
    if (path.endsWith("/design-room"))
      return send({
        project_id: "project_one",
        revision,
        brief: "Review the release",
        elements: [],
        turns,
      });
    if (path.endsWith("/draft-document")) {
      expect(route.request().postDataJSON().question).toBe(
        "Draft the rollout.",
      );
      return send({ markdown: "# Rollout plan", base_revision: revision });
    }
    if (path.endsWith("/ask")) {
      const { question, edit_board } = route.request().postDataJSON();
      expect(edit_board).toBe(question === "Show the dependencies.");
      if (question === "Suggest tasks.") {
        turns.push({
          revision: ++revision,
          question,
          reply: "### Check the release",
        });
        return send({ revision });
      }
      const own = ++revision;
      turns.push({ revision, question, reply: "**Friday** works." });
      turns.push({
        revision: ++revision,
        question: "Another question",
        reply: "Someone else’s answer",
      });
      return send({ revision: own });
    }
    return send({ items: [] });
  });
  await mockSpeech(page);
});

const url = "/app/projects/project_one/design?view=conversation";
test("native dictation shows real microphone levels, settles in silence and releases the meter", async ({
  page,
}) => {
  await page.goto(url);
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const stream = context.createMediaStreamDestination();
      const gain = context.createGain();
      const tone = context.createOscillator();
      gain.gain.value = 0;
      tone.connect(gain).connect(stream);
      tone.start();
      const track = stream.stream.getAudioTracks()[0];
      window.addEventListener("mic-level", (event) => {
        gain.gain.value = (event as CustomEvent<number>).detail;
        document.body.dataset.meterTrack = track.readyState;
      });
      document.body.dataset.meterTrack = track.readyState;
      return stream.stream;
    };
  });
  const level = (volume: number) =>
    page.evaluate(
      (value) =>
        window.dispatchEvent(new CustomEvent("mic-level", { detail: value })),
      volume,
    );
  const bars = page.locator('.voice-wave[data-meter="true"] span');
  const height = () =>
    bars.evaluateAll((elements) =>
      Math.max(...elements.map((bar) => bar.getBoundingClientRect().height)),
    );
  await page.getByRole("button", { name: "Talk and send" }).click();
  await expect(page.locator("body")).toHaveAttribute(
    "data-meter-track",
    "live",
  );
  await expect(bars.first()).toHaveCSS("animation-name", "none");
  await expect.poll(height).toBeLessThan(5);
  await level(0.2);
  await expect.poll(height).toBeGreaterThan(20);
  await level(0);
  await expect.poll(height, { timeout: 1200 }).toBeLessThan(5);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect
    .poll(async () => {
      await level(0);
      return page.locator("body").getAttribute("data-meter-track");
    })
    .toBe("ended");
});

test("auto-send accepts only the current final phrase, once", async ({
  page,
}) => {
  const questions: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/ask"))
      questions.push(request.postDataJSON().question);
  });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const finish = () =>
    page.evaluate(() => window.dispatchEvent(new Event("finish-speech")));
  await page.goto(url);
  await button("Talk and send").click();
  await button("Cancel").click();
  await finish();
  await expect(page.getByText("Ready to talk")).toHaveClass("sr-only");
  await page.evaluate(() => localStorage.setItem("words", "   "));
  await button("Talk and send").click();
  await finish();
  await expect(page.getByText(/No speech detected/)).toBeVisible();
  await page.evaluate(() => localStorage.setItem("words", "x".repeat(4001)));
  await button("Talk and send").click();
  await finish();
  await expect(page.getByText(/exceed the message limit/)).toBeVisible();
  await page.locator("#room-question").fill("Team,");
  await page.evaluate(() => localStorage.setItem("words", "when can we ship?"));
  await button("Talk and send").click();
  await expect(page.locator("#room-question")).toHaveValue(
    "Team, when can we ship?",
  );
  expect(questions).toEqual([]);
  await finish();
  await expect(page.getByText("Speaking", { exact: true })).toHaveClass(
    "sr-only",
  );
  await page.keyboard.press("Escape");
  await expect(page.getByText("Ready to talk")).toHaveClass("sr-only");
  expect(questions).toEqual(["Team, when can we ship?"]);
});

test("Escape stops the voice test before dismissing settings", async ({
  page,
}) => {
  await page.goto(url);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Talk and send").click();
  await button("Cancel").click();
  await button("Voice settings").click();
  await button("Test voice").click();
  await expect(button("Stop audio")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button("Test voice")).toBeVisible();
  await expect(page.getByText("Ready to talk")).toHaveClass("sr-only");
  await page.keyboard.press("Escape");
  await expect(button("Test voice")).toHaveCount(0);
});

test("voice drafts are reviewed and only this tab’s answer is read", async ({
  page,
}) => {
  await page.goto(url);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const field = page.locator("#room-question");
  const tooltip = (name: string) =>
    page.getByRole("tooltip", { name, exact: true });
  await expect(button("Talk and send")).not.toHaveAttribute("title", /.*/);
  await button("Talk and send").hover();
  await expect(tooltip("Talk and send")).toBeVisible();
  await button("Talk and send").click();
  await expect(page.getByText("Listening…")).toHaveClass("sr-only");
  await expect(page.getByText(/Your browser may send audio/)).toHaveCount(0);
  await expect(button("Cancel")).toHaveText("");
  await expect(button("Send now")).toHaveText("");
  await button("Cancel").focus();
  await expect(tooltip("Cancel recording")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(button("Send now")).toBeFocused();
  await expect(tooltip("Send now")).toBeVisible();
  await page.keyboard.press("Shift+Tab");
  await expect(tooltip("Cancel recording")).toBeVisible();
  await button("Cancel").click();
  await expect(page.getByText("Ready to talk")).toHaveClass("sr-only");
  await button("Voice settings").click();
  await page.getByLabel("Send after speaking").uncheck();
  await page.getByLabel("Reply voice").selectOption("system");
  await page.keyboard.press("Escape");
  await button("Start talking").click();
  await expect(field).toHaveValue("When");
  await expect(page.getByText("Listening…")).toHaveClass("sr-only");
  await expect(button("Finish")).toHaveText("");
  await expect(button("Send message")).toBeHidden();
  await page.evaluate(() => window.dispatchEvent(new Event("finish-speech")));
  await expect(field).toBeEditable();
  await expect(page.getByText("Review your message")).toHaveClass("sr-only");
  await expect(field).toBeFocused();
  await expect(button("Send message")).toHaveText("");
  await field.fill("When can we ship?");
  await button("Send message").click();
  await expect(page.getByText("Someone else’s answer")).toBeVisible();
  await expect(page.getByText("Speaking", { exact: true })).toHaveClass(
    "sr-only",
  );
  await button("Stop reply audio").hover();
  await expect(tooltip("Stop reply audio (Esc)")).toBeVisible();
  await button("Stop reply audio").click();
  expect(await page.evaluate(() => localStorage.getItem("spoken"))).toBe(
    "Friday works.",
  );
  expect(await page.evaluate(() => localStorage.getItem("stopped"))).toBe(
    "yes",
  );
  await button("Voice settings").click();
  await page.getByLabel("Read replies aloud").uncheck();
  await page.keyboard.press("Escape");
  await page.evaluate(() => localStorage.setItem("words", "Suggest tasks."));
  await button("Start talking").click();
  await button("Finish").click();
  await field.press("Enter");
  await expect(page.getByText("Check the release")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("spoken"))).toBe(
    "Friday works.",
  );
  await button("Read reply aloud").last().click();
  await expect(page.getByText("Speaking", { exact: true })).toHaveClass(
    "sr-only",
  );
  expect(await page.evaluate(() => localStorage.getItem("spoken"))).toBe(
    "Friday works.Check the release",
  );
});

test("cancelling, permission denial and leaving the conversation preserve typed text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await page.goto(url);
  const field = page.locator("#room-question");
  const send = page.getByRole("button", { name: "Send message" });
  const mic = page.getByRole("button", { name: "Talk and send", exact: true });
  await expect(send).toBeInViewport();
  expect((await send.boundingBox())!.y).toBe((await mic.boundingBox())!.y);
  await field.fill("Team");
  await mic.click();
  await expect(field).toHaveValue("Team When");
  const wave = await page.locator(".voice-wave").boundingBox();
  const sendNow = await page
    .getByRole("button", { name: "Send now" })
    .boundingBox();
  expect(wave!.y).toBeGreaterThanOrEqual(sendNow!.y);
  expect(wave!.y + wave!.height).toBeLessThanOrEqual(
    sendNow!.y + sendNow!.height,
  );
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(field).toHaveValue("Team");
  await page.evaluate(() => localStorage.setItem("words", "denied"));
  await mic.click();
  await expect(page.getByText(/Allow microphone access/)).toBeVisible();
  await expect(field).toBeEditable();
  await page.evaluate(() => localStorage.clear());
  await mic.click();
  await openDiagram(page);
  await page.getByRole("button", { name: "Edit with AI" }).click();
  await expect(field).toHaveValue("Team");
  expect(await page.evaluate(() => localStorage.getItem("aborted"))).toBe(
    "yes",
  );
  await expect(page.getByText("Listening…")).toBeHidden();
  await expect(mic).toBeEnabled();
});

test("closing voice controls keeps an unsent draft and never starts the next turn automatically", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(url);
  let requests = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/ask")) requests++;
  });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const field = page.locator("#room-question");
  await button("Talk and send").click();
  await button("Cancel").click();
  await button("Voice settings").click();
  await page.getByLabel("Send after speaking").uncheck();
  await page.keyboard.press("Escape");
  await button("Start talking").click();
  await button("Finish").click();
  await expect(field).toHaveValue("When");
  await expect(button("Send message")).toBeInViewport();
  await button("Start talking").click();
  await expect(field).toHaveValue("When When");
  await button("Cancel").click();
  await button("Close voice controls").click();
  await expect(field).toBeEditable();
  await expect(field).toHaveValue("When");
  expect(requests).toBe(0);
});

test("typing stays available without speech recognition", async ({ page }) => {
  await page.goto(url);
  await page.evaluate(() => {
    for (const name of [
      "SpeechRecognition",
      "webkitSpeechRecognition",
      "AudioWorkletNode",
    ])
      Object.defineProperty(window, name, { value: undefined });
  });
  await page.getByRole("button", { name: "Voice controls" }).click();
  await expect(page.getByText(/Voice input needs/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Talk and send" }),
  ).toBeHidden();
  await page.locator("#room-question").fill("What did we decide?");
  await expect(
    page.getByRole("button", { name: "Send message" }),
  ).toBeEnabled();
});

test("voice, speed and automatic playback follow the signed-in user on this browser", async ({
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
  const openSettings = async () => {
    await page
      .getByRole("button", { name: /^(Talk and send|Start talking)$/ })
      .click();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Voice settings" }).click();
  };
  const voice = page.getByLabel("Reply voice");
  const speed = page.getByLabel("Speaking speed");
  const read = page.getByLabel("Read replies aloud");
  const autoSend = page.getByLabel("Send after speaking");
  await page.goto(url);
  await openSettings();
  const alan = process.env.VITE_ENABLE_ALAN === "1";
  await expect(voice.locator('option[value="alan"]')).toHaveCount(alan ? 1 : 0);
  const choice = alan ? "alan" : "cori";
  await voice.selectOption(choice);
  if (alan)
    await expect(
      page.getByText(/not licensed for commercial use/),
    ).toBeVisible();
  await speed.selectOption("1.3");
  await read.uncheck();
  await autoSend.uncheck();
  id = "bob";
  await page.reload();
  await openSettings();
  await expect(voice).toHaveValue("alba");
  await expect(speed).toHaveValue("1.15");
  await expect(read).toBeChecked();
  await expect(autoSend).toBeChecked();
  id = "alice";
  await page.reload();
  await openSettings();
  await expect(voice).toHaveValue(choice);
  await expect(speed).toHaveValue("1.3");
  await expect(read).not.toBeChecked();
  await expect(autoSend).not.toBeChecked();
});

test("Whiteboard and Documentation send finished speech to their own actions", async ({
  page,
}) => {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const dictate = async (text: string) => {
    await page.evaluate((words) => localStorage.setItem("words", words), text);
    await button("Talk and send").click();
    await button("Send now").click();
    await expect(page.getByText("Speaking", { exact: true })).toHaveClass(
      "sr-only",
    );
  };
  await page.goto(url);
  await openDiagram(page);
  await page.getByRole("button", { name: "Edit with AI" }).click();
  await dictate("Show the dependencies.");
  await page.goBack();
  await expect(page.getByText("Speaking", { exact: true })).toBeHidden();
  await dictate("Draft the rollout.");
  expect(await page.evaluate(() => localStorage.getItem("spoken"))).toBe(
    "Friday works.Rollout plan",
  );
});

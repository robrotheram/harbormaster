import { test, expect } from "@playwright/test";

test("local voice plays real speech and transcribes it in Firefox without system voices", async ({
  page,
}) => {
  test.setTimeout(60000);
  await page.routeWebSocket("**/design-room/live*", (socket) =>
    socket.send(JSON.stringify({ connections: 1 })),
  );
  const turns: { revision: number; question: string; reply: string }[] = [];
  await page.route("**/ui-api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/projects"))
      return route.fulfill({
        json: { items: [{ id: "project_one", name: "Meeting" }] },
      });
    if (path.endsWith("/workspaces"))
      return route.fulfill({
        json: {
          items: [{ id: "ws_one", project_id: "project_one", ready: true }],
        },
      });
    if (path.endsWith("/ask")) {
      turns.push({
        revision: 2,
        question: route.request().postDataJSON().question,
        reply: "We have plenty of time. The meeting starts at five.",
      });
      return route.fulfill({ json: { revision: 2 } });
    }
    if (path.endsWith("/design-room"))
      return route.fulfill({
        json: {
          project_id: "project_one",
          revision: 1 + turns.length,
          elements: [],
          turns,
        },
      });
    return route.fulfill({ json: { items: [] } });
  });
  await page.addInitScript(() => {
    // Exercise local dictation even when Firefox exposes native recognition.
    for (const name of [
      "speechSynthesis",
      "SpeechRecognition",
      "webkitSpeechRecognition",
    ])
      Object.defineProperty(window, name, { value: undefined });
    // Route the rendered test phrase back through a MediaStream as microphone input.
    let phrase: AudioBuffer;
    let rendered = 0;
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.buffer && this.buffer !== phrase) {
        phrase = this.buffer;
        document.body.dataset.renderedPhrases = String(++rendered);
      }
      start.apply(this, args);
    };
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const destination = context.createMediaStreamDestination();
      if (!phrase) {
        const track = destination.stream.getAudioTracks()[0];
        const stop = track.stop.bind(track);
        track.stop = () => {
          stop();
          document.body.dataset.micState = track.readyState;
        };
        return destination.stream;
      }
      const source = context.createBufferSource();
      source.onended = () => {
        document.body.dataset.phraseEnded = "yes";
      };
      source.buffer = phrase;
      source.connect(destination);
      source.start(context.currentTime + 0.25);
      return destination.stream;
    };
  });
  await page.goto("/app/projects/project_one/design?view=conversation");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Talk and send").click();
  await expect(page.getByText("Listening…")).toHaveClass("sr-only");
  await button("Cancel").click();
  await expect(page.locator("body")).toHaveAttribute("data-mic-state", "ended");
  await button("Voice settings").click();
  await expect(page.getByLabel("Speaking speed")).toHaveValue("1.15");
  await button("Test voice").click();
  await expect(button("Test voice")).toBeVisible({ timeout: 20000 });
  const voice = page.getByLabel("Reply voice");
  await expect(voice).toHaveValue("alba");
  const choice = process.env.VITE_ENABLE_ALAN === "1" ? "alan" : "cori";
  const loaded = page.waitForResponse("**/voice/" + choice + ".onnx");
  await voice.selectOption(choice);
  expect((await loaded).ok()).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await button("Close voice controls").click();
  // Hold the recognizer back until the entire phrase has been spoken.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/voice/vosk.worker.js", async (route) => {
    await gate;
    await route.continue();
  });
  const worker = page.waitForRequest("**/voice/vosk.worker.js");
  await button("Talk and send").click();
  await worker;
  await expect(page.getByText("Listening…")).toHaveClass("sr-only");
  const field = page.locator("#room-question");
  // Real samples should lift at least one bar above the quiet baseline.
  const meter = page.locator('.voice-wave[data-meter="true"] span');
  await expect
    .poll(() =>
      meter.evaluateAll((bars) =>
        bars.some((bar) => bar.getBoundingClientRect().height > 6),
      ),
    )
    .toBe(true);
  await expect(page.locator("body")).toHaveAttribute(
    "data-phrase-ended",
    "yes",
  );
  await expect
    .poll(
      () =>
        meter.evaluateAll(
          (bars) =>
            bars.length > 0 &&
            bars.every((bar) => bar.getBoundingClientRect().height < 5),
        ),
      { timeout: 1500 },
    )
    .toBe(true);
  expect(turns).toHaveLength(0);
  release();
  await expect.poll(() => turns.length, { timeout: 15000 }).toBe(1);
  expect(turns[0].question).toMatch(/voice|playback|working/i);
  await expect(button("Stop reply audio")).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute(
    "data-rendered-phrases",
    "3",
    { timeout: 20000 },
  );
  await expect(page.getByText("Speaking", { exact: true })).toHaveClass(
    "sr-only",
  );
  await expect(page.locator('.voice-wave[data-meter="true"]')).toBeVisible();
  await expect(page.getByText("Ready to talk")).toHaveClass("sr-only", {
    timeout: 20000,
  });
  await expect(page.getByRole("alert")).toHaveCount(0);
  await button("Voice settings").click();
  await page.getByLabel("Send after speaking").uncheck();
  await page.keyboard.press("Escape");
  await button("Start talking").click();
  await expect(field).toHaveValue(/meeting|starts|five/i);
  await button("Finish").click();
  await expect(field).toBeEditable({ timeout: 1500 });
  await expect(field).toHaveValue(/meeting|starts|five/i);
  await button("Voice settings").click();
  await page.getByLabel("Speaking speed").selectOption("1.3");
  await page.keyboard.press("Escape");
  await button("Read reply aloud").click();
  await expect(page.getByText("Speaking", { exact: true })).toHaveClass(
    "sr-only",
    {
      timeout: 15000,
    },
  );
  await page.keyboard.press("Escape");
  await expect(button("Read reply aloud")).toBeVisible();
  await expect(page.getByText("Review your message")).toHaveClass("sr-only");
  await button("Read reply aloud").click();
  await button("Start talking").click();
  await expect(button("Stop reply audio")).toBeHidden();
  await button("Cancel").click();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

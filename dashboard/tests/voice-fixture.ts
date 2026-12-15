import type { Page } from "@playwright/test";

export async function mockSpeech(page: Page) {
  await page.addInitScript(() => {
    // Use the stubbed system voice for local operator chats.
    localStorage.setItem(
      "workbench.discussion-voice.local",
      JSON.stringify({ voice: "system" }),
    );
    class Input {
      onresult!: (result: unknown) => void;
      onend!: () => void;
      onerror!: (error: unknown) => void;
      start() {
        const text = localStorage.getItem("words") ?? "When";
        if (text === "denied") return this.onerror({ error: "not-allowed" });
        this.onresult({
          results: [{ 0: { transcript: text }, isFinal: false }],
        });
        window.addEventListener(
          "finish-speech",
          () => {
            this.onresult({
              results: [{ 0: { transcript: text }, isFinal: true }],
            });
            this.onend();
          },
          { once: true },
        );
      }
      stop() {
        this.onend();
      }
      abort() {
        localStorage.setItem("aborted", "yes");
        this.onend();
      }
    }
    Object.defineProperty(window, "SpeechRecognition", {
      value: Input,
      configurable: true,
    });
    Object.defineProperty(window, "speechSynthesis", {
      value: {
        getVoices: () => [{}],
        speak: (utterance: SpeechSynthesisUtterance) => {
          utterance.onstart?.(new Event("start") as SpeechSynthesisEvent);
          localStorage.setItem(
            "spoken",
            (localStorage.getItem("spoken") ?? "") + utterance.text,
          );
        },
        cancel: () => localStorage.setItem("stopped", "yes"),
      },
    });
  });
}

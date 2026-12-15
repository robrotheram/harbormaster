import wasmUrl from "@lichess-org/vosk-browser/dist/vosk.wasm?url";
import type { ClientMessage, ServerMessage } from "@lichess-org/vosk-browser";
import captureUrl from "./capture.worklet.js?url";

export class LocalDictation {
  private pcm?: Float32Array;
  readonly sampleScale = 1 / 32768;

  samples() {
    return this.pcm;
  }
  private worker = new Worker(
    import.meta.env.BASE_URL + "voice/vosk.worker.js",
    { type: "module" },
  );
  private id = "";
  private stream?: MediaStream;
  private context?: AudioContext;
  private timeout?: number;

  // Capture from the first tap, even while the English model downloads.
  // The recording and model load both have a one-minute limit.
  private pending?: ClientMessage[] = [];
  private loadTimeout: number;
  private receive?: (data: ServerMessage) => void;

  constructor(private error: (message: string) => void) {
    const failed = () =>
      error("Could not load local dictation. Tap the microphone to retry.");
    this.loadTimeout = window.setTimeout(failed, 60000);
    this.worker.onerror = failed;
    this.worker.onmessage = ({ data }: MessageEvent<ServerMessage>) => {
      if (!this.pending) return this.receive?.(data);
      if (data.event !== "load" || !data.result) return failed();
      clearTimeout(this.loadTimeout);
      for (const message of this.pending) this.worker.postMessage(message);
      this.pending = undefined;
    };
    this.worker.postMessage({
      action: "set",
      key: "logLevel",
      value: -1,
    } satisfies ClientMessage);
    this.worker.postMessage({
      action: "load",
      wasmUrl,
      modelUrl:
        import.meta.env.BASE_URL + "voice/vosk-model-small-en-us-0.15.zip",
    } satisfies ClientMessage);
  }

  private send(message: ClientMessage) {
    if (this.pending) this.pending.push(message);
    else this.worker.postMessage(message);
  }

  private disconnect() {
    this.pcm = undefined;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = undefined;
    void this.context?.close();
    this.context = undefined;
  }

  abort() {
    this.receive = undefined;
    if (this.pending) this.pending.length = 0;
    else if (this.id) this.send({ action: "remove", recognizerId: this.id });
    this.id = "";

    this.disconnect();
    clearTimeout(this.timeout);
  }

  close() {
    this.abort();
    clearTimeout(this.loadTimeout);
    this.worker.onmessage = null;
    this.worker.onerror = null;
    this.worker.terminate();
  }

  stop() {
    if (!this.stream) return;
    this.disconnect();
    this.send({ action: "retrieveFinalResult", recognizerId: this.id });
  }

  async start(
    preview: (text: string) => void,
    complete: (text: string) => void,
    listening: () => void,
  ) {
    const recognizerId = (this.id = crypto.randomUUID());
    const current = () => recognizerId === this.id;
    try {
      const context = (this.context = new AudioContext());
      await context.resume();
      await context.audioWorklet.addModule(captureUrl);
      if (!current()) return;
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
      if (!current()) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      this.stream = stream;
      const sampleRate = context.sampleRate;
      const input = new AudioWorkletNode(context, "voice-capture");
      input.connect(context.destination);
      this.send({ action: "create", recognizerId, sampleRate });

      this.receive = (data) => {
        if (
          !current() ||
          data.event === "load" ||
          data.recognizerId !== recognizerId
        )
          return;
        if (data.event === "partialresult") {
          preview(data.result.partial);
        } else if (
          data.event === "result" &&
          (data.result.text || !this.stream)
        ) {
          this.abort();
          complete(data.result.text);
        } else if (data.event === "error") {
          this.error(
            "Local dictation stopped. Try again or type your message.",
          );
        }
      };
      input.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
        if (!current() || !this.stream) return;
        this.pcm = data;
        this.send({ action: "audioChunk", recognizerId, data, sampleRate });
      };
      context.createMediaStreamSource(stream).connect(input);
      listening();
      this.timeout = window.setTimeout(() => this.stop(), 60000);
    } catch (e) {
      if (!current()) return;
      this.error(
        e instanceof DOMException && e.name === "NotAllowedError"
          ? "Allow microphone access in your browser and try again."
          : "Could not start dictation. Check the microphone and try again.",
      );
    }
  }
}

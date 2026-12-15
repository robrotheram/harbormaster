import type { ReplyVoice } from "./voice-preferences";
import NeuralVoice from "./neural-voice.worker?worker";

export function speechChunks(text: string) {
  const chunks: string[] = [];
  for (const { segment } of new Intl.Segmenter("en", {
    granularity: "sentence",
  }).segment(text)) {
    let rest = segment.trim();
    while (rest.length > 100) {
      const first = rest.slice(0, 100);
      const clause = first.match(/^.{25,}[,;:]\s/s)?.[0];
      const end =
        clause?.length ||
        (first.lastIndexOf(" ") > 0 ? first.lastIndexOf(" ") : 100);
      chunks.push(rest.slice(0, end).trim());
      rest = rest.slice(end).trim();
    }
    if (rest) chunks.push(rest);
  }
  return chunks;
}

export class ReplyAudio {
  private context?: AudioContext;
  private analyser?: AnalyserNode;
  private buffer = new Float32Array(1024);
  private worker?: Worker;
  private voice?: ReplyVoice;
  private utterance?: SpeechSynthesisUtterance;
  private timer?: number;
  private sources = new Set<AudioBufferSourceNode>();
  private id = 0;

  samples() {
    if (!this.analyser) return;
    this.analyser.getFloatTimeDomainData(this.buffer);
    return this.buffer;
  }

  // Unlock Web Audio on a gesture and load the voice during dictation.
  prepare(voice: ReplyVoice) {
    if (this.voice !== voice) {
      this.worker?.terminate();
      this.worker = undefined;
      this.voice = voice;
    }
    if (voice === "system" || !window.AudioContext) return;
    this.context ??= new AudioContext();
    void this.context.resume().catch(() => {});
    if (!this.worker) {
      this.worker = new NeuralVoice();
      this.worker.postMessage({ voice });
    }
  }

  stop() {
    this.id++;
    clearTimeout(this.timer);
    for (const source of this.sources) source.stop();
    this.sources.clear();
    if (this.utterance) {
      this.utterance = undefined;
      window.speechSynthesis.cancel();
    }
  }

  close() {
    this.stop();
    this.worker?.terminate();
    this.worker = undefined;
    void this.context?.close();
    this.context = undefined;
    this.analyser = undefined;
  }

  play(
    text: string,
    rate: number,
    voice: ReplyVoice,
    started: () => void,
    done: (error?: string) => void,
  ) {
    this.stop();
    const id = this.id;
    const fail = () => {
      if (id !== this.id) return;
      this.stop();
      done("Could not play audio. Check sound permissions and try Test voice.");
    };
    this.prepare(voice);
    if (voice === "system" || !window.AudioContext) {
      const utterance = (this.utterance = new SpeechSynthesisUtterance(text));
      utterance.rate = rate;
      utterance.onstart = () => {
        if (id === this.id) started();
      };
      utterance.onend = () => {
        if (id !== this.id) return;
        this.utterance = undefined;
        done();
      };
      utterance.onerror = fail;
      window.speechSynthesis.speak(utterance);
      return;
    }
    const context = this.context!;
    const worker = this.worker!;
    const chunks = speechChunks(text);
    if (!this.analyser) {
      this.analyser = context.createAnalyser();
      this.analyser.fftSize = this.buffer.length;
      this.analyser.connect(context.destination);
    }
    const analyser = this.analyser;
    let nextStart = context.currentTime;
    let pending = false;
    // Keep one sentence queued ahead. Stopping a reply cancels both sources
    // immediately, and the generation id discards late inference results.
    const pump = () => {
      if (id !== this.id || pending || this.sources.size >= 2) return;
      const chunk = chunks.shift();
      if (!chunk) {
        if (!this.sources.size) done();
        return;
      }
      pending = true;
      this.timer = window.setTimeout(fail, 30000);
      worker.postMessage({ id, text: chunk, rate });
    };
    worker.onerror = fail;
    worker.onmessage = ({ data }) => {
      if (data.id !== id || id !== this.id) return;
      clearTimeout(this.timer);
      pending = false;
      if (!data.samples?.length || context.state !== "running") return fail();
      const buffer = context.createBuffer(
        1,
        data.samples.length,
        data.sampleRate,
      );
      buffer.copyToChannel(data.samples, 0);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(analyser);
      this.sources.add(source);
      source.onended = () => {
        this.sources.delete(source);
        pump();
      };
      const start = Math.max(context.currentTime, nextStart);
      source.start(start);
      started();
      nextStart = start + buffer.duration;
      pump();
    };
    pump();
  }
}

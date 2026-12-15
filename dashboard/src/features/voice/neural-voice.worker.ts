import type { LocalVoice } from "./voice-preferences";
import { env, InferenceSession, Tensor } from "onnxruntime-web/wasm";
import wasm from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import { phonemize } from "phonemizer";

env.wasm.numThreads = 1;
env.wasm.wasmPaths = { wasm: new URL(wasm, self.location.href).href };

type Voice = {
  audio: { sample_rate: number };
  espeak: { voice: string };
  inference: { noise_scale: number; length_scale: number; noise_w: number };
  phoneme_id_map: Record<string, number[]>;
};

async function load(name: LocalVoice) {
  const base = import.meta.env.BASE_URL + "voice/" + name;
  const [voice, session] = await Promise.all([
    fetch(base + ".json").then((response) => response.json() as Promise<Voice>),
    InferenceSession.create(base + ".onnx", { executionProviders: ["wasm"] }),
  ]);
  return { voice, session };
}

// Piper interleaves padding with phonemes. These voices treat diphthongs such as
// the "i" in "five" as a single symbol, so match pairs before individual phones.
async function encode(text: string, voice: Voice) {
  const parts = await phonemize(text, voice.espeak.voice);
  const phones =
    parts.join(", ").normalize("NFD") + (text.match(/[?!.:,;]$/)?.[0] ?? ".");
  const map = voice.phoneme_id_map;
  const ids = [...map["^"], ...map["_"]];
  for (let i = 0; i < phones.length; i++) {
    const pair = phones.slice(i, i + 2);
    const symbol = pair.length === 2 && map[pair] ? pair : phones[i];
    if (!map[symbol]) continue;
    ids.push(...map[symbol], ...map["_"]);
    i += symbol.length - 1;
  }
  ids.push(...map["$"]);
  return BigInt64Array.from(ids, BigInt);
}

let model: Promise<Awaited<ReturnType<typeof load>> | null>;
self.onmessage = async ({
  data,
}: MessageEvent<
  { voice: LocalVoice } | { id: number; text: string; rate: number }
>) => {
  if ("voice" in data) {
    model = load(data.voice).catch(() => null);
    return;
  }
  const { id, text, rate } = data;
  try {
    const engine = await model;
    if (!engine) throw new Error("Voice unavailable");
    const { voice, session } = engine;
    const ids = await encode(text, voice);
    const { noise_scale, length_scale, noise_w } = voice.inference;
    const { output } = await session.run({
      input: new Tensor("int64", ids, [1, ids.length]),
      input_lengths: new Tensor(
        "int64",
        BigInt64Array.of(BigInt(ids.length)),
        [1],
      ),
      scales: new Tensor(
        "float32",
        Float32Array.of(noise_scale, length_scale / rate, noise_w),
        [3],
      ),
    });
    const samples = output.data as Float32Array;
    let peak = 0.01;
    for (const value of samples) peak = Math.max(peak, Math.abs(value));
    for (let i = 0; i < samples.length; i++) samples[i] *= 0.92 / peak;
    // The model adds silence on both sides. Keep a small lead-in for soft
    // consonants and one conversational pause between queued sentences.
    const sampleRate = voice.audio.sample_rate;
    const audible = (value: number) => Math.abs(value) > 0.008;
    const start = Math.max(
      0,
      samples.findIndex(audible) - Math.round(sampleRate * 0.05),
    );
    const end = samples.findLastIndex(audible) + Math.round(sampleRate * 0.13);
    self.postMessage({ id, samples: samples.slice(start, end), sampleRate });
  } catch {
    self.postMessage({ id, error: true });
  }
};

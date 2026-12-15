import { useEffect, useRef } from "react";

const bars = 57;
const pattern = Array.from({ length: bars }, (_, i) => {
  const envelope = Math.sin((Math.PI * i) / (bars - 1));
  const amplitude = Math.abs(Math.sin(i * 0.32) * Math.cos(i * 0.86));
  return {
    height: 10 + envelope * (16 + 74 * amplitude) + "%",
  };
});

type Signal = {
  samples(): Float32Array | undefined;
  sampleScale?: number;
};

// Built-in speech recognition doesn't expose its samples. Only attach a
// local analyser while recognition is listening, never to the speakers.
function monitorMicrophone(onSignal: (signal: Signal) => void) {
  let closed = false;
  let stream: MediaStream | undefined;
  let context: AudioContext | undefined;
  function close() {
    closed = true;
    stream?.getTracks().forEach((track) => track.stop());
    void context?.close();
  }
  async function start() {
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) return;
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (closed) return close();
    context = new AudioContext();
    const analyser = context.createAnalyser();
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    await context.resume();
    if (!closed)
      onSignal({
        samples() {
          analyser.getFloatTimeDomainData(samples);
          return samples;
        },
      });
  }
  // Recognition can still work if the browser refuses a separate meter.
  void start().catch(close);
  return close;
}

export function VoiceWave({
  source,
}: {
  source: Signal | "browser-mic" | null;
}) {
  const wave = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!source) return;
    const elements = Array.from(wave.current!.children) as HTMLElement[];
    const heights = new Float32Array(bars);
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame: number;
    function start(signal: Signal) {
      let last = 0;
      function draw(now: number) {
        frame = requestAnimationFrame(draw);
        if (now - last < (motion.matches ? 150 : 32)) return;
        last = now;
        const samples = signal.samples();
        const length = samples?.length ?? 0;
        let offset = 0;
        // Each bar measures part of the latest audio buffer. A short decay
        // smooths peaks without replaying old speech during a pause.
        elements.forEach((element, i) => {
          const end = Math.floor(((i + 1) * length) / bars);
          let peak = 0;
          while (samples && offset < end)
            peak = Math.max(peak, Math.abs(samples[offset++]));
          const volume = peak * (signal.sampleScale ?? 1);
          const height = Math.min(
            1,
            Math.sqrt(Math.max(0, volume - 0.008) * 3),
          );
          heights[i] = Math.max(height, motion.matches ? 0 : heights[i] * 0.63);
          element.style.transform = `scaleY(${0.08 + heights[i] * 0.92})`;
        });
      }
      frame = requestAnimationFrame(draw);
    }
    const close =
      source === "browser-mic" ? monitorMicrophone(start) : start(source);
    return () => {
      cancelAnimationFrame(frame);
      close?.();
    };
  }, [source]);

  return (
    <div
      key={source ? "meter" : "pattern"}
      className="voice-wave"
      data-meter={!!source}
      ref={wave}
      aria-hidden="true"
    >
      {pattern.map((style, i) => (
        <span key={i} style={source ? undefined : style} />
      ))}
    </div>
  );
}

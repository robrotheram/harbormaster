// Deliver mono PCM to the recognizer in short batches, without monitoring the mic.
class VoiceCapture extends AudioWorkletProcessor {
  samples = new Float32Array(2048);
  offset = 0;
  process([channels], [output]) {
    // Empty input still counts toward the recognizer's trailing silence.
    // The output stays zero so the mic never feeds back into the speakers.
    for (const sample of channels[0] ?? output[0]) {
      this.samples[this.offset++] = sample * 32768;
      if (this.offset === this.samples.length) {
        this.port.postMessage(this.samples, [this.samples.buffer]);
        this.samples = new Float32Array(2048);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("voice-capture", VoiceCapture);

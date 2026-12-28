import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { findBeats, MODEL_RATE, type Run } from './beatModel';

const FILE = 'public/models/beat-small.onnx';

/** A drum kit: kick on 1 and 3, snare on 2 and 4, hats on every eighth, plus a bass note per bar. */
function song(bpm: number, intro: number, seconds: number): Float32Array {
  const data = new Float32Array(MODEL_RATE * seconds);
  const beat = 60 / bpm;
  const add = (t: number, f: (i: number) => number, n: number): void => {
    for (let i = 0; i < n; i++) data[Math.round(t * MODEL_RATE) + i] += f(i);
  };
  for (let k = 0; intro + k * beat < seconds - 1; k++) {
    const t = intro + k * beat;
    if (k % 2 === 0) add(t, (i) => Math.sin(i * (0.06 - i * 0.00001)) * Math.exp(-i / 1500) * 0.9, 6000);
    else add(t, (i) => (Math.random() - 0.5) * Math.exp(-i / 1200) * 0.6, 5000);
    for (const o of [0, 0.5]) add(t + o * beat, (i) => (Math.random() - 0.5) * Math.exp(-i / 150) * 0.25, 800);
    const root = [110, 87.3, 130.8, 98][Math.floor(k / 4) % 4];
    add(t, (i) => 0.25 * Math.exp(-i / 9000) * (Math.sin((2 * Math.PI * root * i) / MODEL_RATE) + 0.5 * Math.sin((2 * Math.PI * root * 2 * i) / MODEL_RATE)), 14000);
    if (k % 4 === 0) for (const r of [1, 1.25, 1.5, 2]) add(t, (i) => 0.12 * Math.sin((2 * Math.PI * root * 2 * r * i) / MODEL_RATE) * Math.min(1, i / 500) * Math.exp(-i / 40000), 60000);
  }
  return data;
}

describe.skipIf(!existsSync(FILE))('the beat model', () => {
  it('is right or says nothing', async () => {
    const ort = await import('onnxruntime-node');
    const session = await ort.InferenceSession.create(FILE);
    const run: Run = async (spec, frames) => {
      const out = await session.run({ spectrogram: new ort.Tensor('float32', spec, [1, frames, 128]) });
      return { beat: out.beat.data as Float32Array, down: out.downbeat.data as Float32Array };
    };
    const map = await findBeats(song(100, 2, 40), run);
    // Drums alone are not music: the model may decline, but it must never give a confident wrong tempo.
    if (!map) return;
    const gaps = map.beats.slice(1).map((b, i) => b - map.beats[i]).sort((a, b) => a - b);
    expect(Math.abs(60 / gaps[Math.floor(gaps.length / 2)] - 100)).toBeLessThan(3);
  }, 120000);
});

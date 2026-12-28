import { describe, expect, it } from 'vitest';
import { barsFromChords, beatTimes, ONSET_FPS } from './chordBeats';
import type { Heard } from './chordListen';

describe('beatTimes', () => {
  it('finds a steady pulse', () => {
    const onset = new Float32Array(Math.round(20 * ONSET_FPS));
    // real hits spread over a few frames
    for (let t = 1; t < 19; t += 0.5) for (let d = -2; d <= 2; d++) onset[Math.round(t * ONSET_FPS) + d] = 3 - Math.abs(d);
    const beats = beatTimes(onset);
    const gaps = beats.slice(1).map((b, i) => b - beats[i]);
    expect(Math.max(...gaps)).toBeLessThan(0.55);
    expect(Math.min(...gaps)).toBeGreaterThan(0.45);
  });
});

describe('barsFromChords', () => {
  const beats = Array.from({ length: 32 }, (_, i) => 1 + i * 0.5);
  it('starts bars where the chords change', () => {
    const heard: Heard = [[0, 'Em'], [4, 'C'], [6, 'D'], [8, 'G']];
    const found = barsFromChords(heard, beats, new Float32Array(1000), 4, 17);
    expect(found?.bpm).toBe(120);
    expect(found?.bars.slice(0, 4)).toEqual([0, 2, 4, 6]);
  });
  it('gives up without enough beats', () => {
    expect(barsFromChords([], [1, 2, 3], new Float32Array(10), 4, 4)).toBeNull();
  });
});

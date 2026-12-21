import { describe, expect, it } from 'vitest';
import { addWindowed, overlapSamples, planSegments, segmentWindow } from './aiChunks';

function coverage(total: number, segment: number, overlap: number): Float32Array {
  const sum = new Float32Array(total);
  const starts = planSegments(total, segment, overlap);
  starts.forEach((start, k) => {
    const valid = Math.min(segment, total - start);
    addWindowed(sum, start, new Float32Array(valid).fill(1), segmentWindow(valid, overlap, k > 0, k < starts.length - 1));
  });
  return sum;
}

describe('AI chunking', () => {
  it('uses one piece for a short clip and none for an empty one', () => {
    expect(planSegments(100, 1000, 250)).toEqual([0]);
    expect(planSegments(1000, 1000, 250)).toEqual([0]);
    expect(planSegments(0, 1000, 250)).toEqual([]);
  });

  it('steps by segment minus overlap and always reaches the end', () => {
    expect(planSegments(1001, 1000, 250)).toEqual([0, 750]);
    const starts = planSegments(5000, 1000, 250);
    expect(starts.slice(0, 3)).toEqual([0, 750, 1500]);
    expect(starts[starts.length - 1] + 1000).toBeGreaterThanOrEqual(5000);
    expect(starts[starts.length - 2] + 1000).toBeLessThan(5000);
  });

  it('cross-fades so every sample is covered with total weight exactly 1', () => {
    for (const total of [900, 1000, 1001, 1749, 1750, 1751, 4321, 10007]) {
      const sum = coverage(total, 1000, 250);
      for (let i = 0; i < total; i++) expect(sum[i]).toBeCloseTo(1, 5);
    }
  });

  it('works with the real model sizes', () => {
    const overlap = overlapSamples();
    expect(overlap).toBe(85995);
    const sum = coverage(44100 * 200 + 123, 343980, overlap);
    let low = Infinity;
    let high = -Infinity;
    for (const value of sum) {
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
    expect(low).toBeGreaterThan(0.999999);
    expect(high).toBeLessThan(1.000001);
  });

  it('leaves the outer edges at full weight', () => {
    const window = segmentWindow(500, 100, false, false);
    expect(window[0]).toBe(1);
    expect(window[499]).toBe(1);
    expect(segmentWindow(500, 100, true, true)[0]).toBeLessThan(0.01);
  });

  it('clips a piece that runs past the end of the target', () => {
    const target = new Float32Array(3);
    addWindowed(target, 2, [1, 1, 1], new Float32Array(3).fill(1));
    expect(Array.from(target)).toEqual([0, 0, 1]);
  });
});

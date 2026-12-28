import { describe, expect, it } from 'vitest';
import { barAt, detectGrid, snapToBeat } from './beats';

/** A drum loop: a low thump on every beat (a heavier one on beat 1) and a click on the off-beats. */
function loop(bpm: number, meter: number, intro: number, seconds = 60) {
  const rate = 22050;
  const data = new Float32Array(rate * seconds);
  const beat = 60 / bpm;
  for (let k = 0; ; k++) {
    const t = intro + k * beat;
    if (t >= seconds - 0.2) break;
    const heavy = k % meter === 0;
    for (let i = 0; i < 2000; i++) data[Math.round(t * rate) + i] += Math.sin(i * 0.05) * Math.exp(-i / 500) * (heavy ? 1 : 0.5);
    for (let i = 0; i < 200; i++) data[Math.round((t + beat / 2) * rate) + i] += (Math.random() - 0.5) * 0.15;
  }
  return { sampleRate: rate, length: data.length, numberOfChannels: 1, getChannelData: () => data };
}

describe('detectGrid', () => {
  it.each([
    [90, 4],
    [120, 4],
    [76, 3],
  ])('finds %i bpm in %i', (bpm, meter) => {
    const grid = detectGrid(loop(bpm, meter, 2.5), meter);
    expect(grid).not.toBeNull();
    expect(Math.abs(grid!.bpm - bpm)).toBeLessThan(1);
    expect(Math.abs(grid!.start - 2.5)).toBeLessThan(0.06);
  });
});

describe('following', () => {
  const grid = { bpm: 120, start: 10 };
  it('says nothing before bar 1', () => expect(barAt(grid, 4, 9)).toBeNull());
  it('counts bars from the start', () => {
    expect(barAt(grid, 4, 10)).toEqual({ bar: 0, at: 0 });
    expect(barAt(grid, 4, 13)).toEqual({ bar: 1, at: 0.5 });
  });
  it('snaps to the nearest beat', () => expect(snapToBeat(grid, 12.3)).toBe(12.5));
});

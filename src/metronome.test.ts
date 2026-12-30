import { describe, expect, it } from 'vitest';
import { gridFromTaps, tapTempo } from './metronome';

describe('tapTempo', () => {
  it('needs three taps, then gives the tempo', () => {
    expect(tapTempo([0, 0.5])).toBeNull();
    expect(tapTempo([0, 0.5, 1])).toBe(120);
    expect(tapTempo([0, 0.6, 1.2, 1.8, 2.4])).toBe(100);
  });
  it('starts over after a pause and ignores one slipped tap', () => {
    expect(tapTempo([0, 0.5, 5, 5.6, 6.2])).toBe(100);
    expect(tapTempo([0, 0.5, 1, 1.5, 2.05, 2.5])).toBe(120);
  });
});

describe('gridFromTaps', () => {
  const found = { bpm: 60, start: 1, bars: [1, 5, 9, 13], meter: 4 };
  it('splits the bars of a grid found at half the real tempo', () => {
    const grid = gridFromTaps(found, 120, null);
    expect(grid.bars).toEqual([1, 3, 5, 7, 9, 11, 13, 15]);
  });
  it('joins the bars of a grid found at double the real tempo', () => {
    expect(gridFromTaps({ ...found, bpm: 120 }, 60, null).bars).toEqual([1, 9]);
  });
  it('keeps a grid that already has this tempo', () => {
    expect(gridFromTaps(found, 61, null)).toBe(found);
  });
  it('makes an even beat at another tempo, lined up with the last tap', () => {
    const grid = gridFromTaps(found, 90, 10);
    expect(grid.bpm).toBe(90);
    expect(grid.bars).toBeUndefined();
    expect(grid.meter).toBe(4);
    expect(grid.start).toBeCloseTo(10 % (60 / 90 * 4), 2);
  });
  it('makes a plain grid when the song had none', () => {
    expect(gridFromTaps(null, 100, null)).toEqual({ bpm: 100, start: 0, by: 'hand' });
  });
});

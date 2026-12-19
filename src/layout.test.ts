import { describe, expect, it } from 'vitest';
import { boxWidth, fitBoxWidths, formatTime, MIN_BOX_WIDTH, songStartTimes } from './layout';

describe('box width', () => {
  it('is proportional to duration', () => {
    expect(boxWidth(60)).toBe(240);
    expect(boxWidth(120)).toBe(480);
  });

  it('keeps a readable minimum for short or missing durations', () => {
    expect(boxWidth(5)).toBe(MIN_BOX_WIDTH);
    expect(boxWidth(0)).toBe(MIN_BOX_WIDTH);
    expect(boxWidth(-4)).toBe(MIN_BOX_WIDTH);
    expect(boxWidth(Number.NaN)).toBe(MIN_BOX_WIDTH);
  });

  it('passes the readable minimum even for tiny values', () => {
    const readable = 140;
    expect(boxWidth(10, readable)).toBe(140);
    expect(boxWidth(60, readable)).toBe(240);
  });

  it('computes running start times from song durations', () => {
    expect(songStartTimes([{ duration: 60 }, { duration: 90 }, { duration: 0 }, { duration: 30 }])).toEqual([
      0, 60, 150, 150,
    ]);
  });

  it('formats times as m:ss', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(65.8)).toBe('1:05');
    expect(formatTime(-3)).toBe('0:00');
    expect(formatTime(Number.NaN)).toBe('0:00');
  });
});

describe('fitBoxWidths', () => {
  const total = (w: number[], gap = 6) => w.reduce((a, b) => a + b, 0) + gap * (w.length - 1);

  it('fills the available width in proportion to duration', () => {
    const w = fitBoxWidths([100, 200, 100], 406, 6);
    expect(total(w)).toBeLessThanOrEqual(406);
    expect(total(w)).toBeGreaterThan(400);
    expect(w[1]).toBeGreaterThan(w[0]);
  });

  it('never goes under the minimum and never overflows when it can fit', () => {
    const w = fitBoxWidths([10, 300, 300, 300], 380, 6);
    expect(w[0]).toBe(MIN_BOX_WIDTH);
    expect(total(w)).toBeLessThanOrEqual(380);
  });

  it('falls back to the minimum (scrolling) when too many songs', () => {
    const w = fitBoxWidths(Array(12).fill(200), 380, 6);
    expect(w.every((x) => x === MIN_BOX_WIDTH)).toBe(true);
  });

  it('handles empty, zero and invalid durations', () => {
    expect(fitBoxWidths([], 400)).toEqual([]);
    expect(fitBoxWidths([0, Number.NaN], 400)).toEqual([MIN_BOX_WIDTH, MIN_BOX_WIDTH]);
  });
});

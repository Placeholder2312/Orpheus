import { describe, expect, it } from 'vitest';
import { boxWidth, formatTime, MIN_BOX_WIDTH, songStartTimes } from './layout';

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

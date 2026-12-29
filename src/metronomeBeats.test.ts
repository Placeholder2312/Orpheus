import { describe, expect, it } from 'vitest';
import { nextBeat, startDelay } from './beats';

describe('nextBeat', () => {
  const steady = { bpm: 120, start: 2 };

  it('counts beats and marks the first of each bar', () => {
    expect(nextBeat(steady, 4, 2)).toEqual({ time: 2, first: true });
    expect(nextBeat(steady, 4, 2.1)).toEqual({ time: 2.5, first: false });
    expect(nextBeat(steady, 4, 3.6)).toEqual({ time: 4, first: true });
  });

  it('keeps counting before bar 1', () => {
    expect(nextBeat(steady, 4, 0)).toEqual({ time: 0, first: true });
    expect(nextBeat(steady, 4, 0.7)).toEqual({ time: 1, first: false });
  });

  it('follows bars of different lengths', () => {
    const uneven = { bpm: 120, start: 0, bars: [0, 2, 4.4] };
    expect(nextBeat(uneven, 4, 2.1).time).toBeCloseTo(2.6);
    expect(nextBeat(uneven, 4, 4.3)).toEqual({ time: 4.4, first: true });
  });
});

describe('startDelay', () => {
  it('puts the point of the song on the next downbeat it can', () => {
    expect(startDelay(10, 2, 0.5, 9)).toBeCloseTo(0.5);
    expect(startDelay(10, 2, 0.5, 9.4)).toBeCloseTo(2.1);
    expect(startDelay(3, 2, 0, 9)).toBeCloseTo(2);
  });
});

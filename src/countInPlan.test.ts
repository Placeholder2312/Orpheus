import { describe, expect, it } from 'vitest';
import { countPlan } from './countInPlan';

describe('countPlan', () => {
  it('counts one bar at the tempo of the song', () => {
    expect(countPlan({ bpm: 120, start: 0 }, 90)).toEqual({ beats: 4, gap: 0.5 });
    expect(countPlan({ bpm: 60, start: 0, meter: 3 }, null).beats).toBe(3);
  });

  it('falls back to the set tempo, then 80', () => {
    expect(countPlan(null, 100).gap).toBeCloseTo(0.6);
    expect(countPlan(null, null).gap).toBeCloseTo(0.75);
  });
});

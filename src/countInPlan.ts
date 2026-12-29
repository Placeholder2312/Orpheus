// How a count-in is timed: one bar of clicks, after which the song starts from its in point.
import type { Grid } from './beats';

export interface CountPlan {
  beats: number;
  /** Seconds between counts. */
  gap: number;
}

/** `own` is the tempo set on the metronome, used when the song's beat is not known. */
export function countPlan(grid: Grid | null, own: number | null): CountPlan {
  const bpm = grid?.bpm ?? own ?? 80;
  return { beats: grid?.meter ?? 4, gap: 60 / Math.min(260, Math.max(30, bpm)) };
}

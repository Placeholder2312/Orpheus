import { barStart, type Grid } from './beats';
import type { Sheet } from './chordModel';

/** One song of a Mashup: its chords as shown, its bar grid, and where it sits in the joined recording. */
export interface MashupPart {
  sheet: Sheet;
  grid: Grid | null;
  /** Seconds into the joined recording where this song starts. */
  offset: number;
  /** The part of the song's own recording that the Mashup uses. */
  from: number;
  to: number;
}

/** The Mashup's bars as one chord sheet and one grid, timed in the joined recording. Songs with no grid or chords are left out. */
/** `origin[i]` is where bar i sits among all the songs' written bars, so a page can find its box. */
export function mashupBars(parts: readonly MashupPart[]): { sheet: Sheet; grid: Grid; origin: number[] } | null {
  const bars: Sheet['bars'] = [];
  const times: number[] = [];
  const origin: number[] = [];
  let before = 0;
  let meter = 0;
  let bpm = 0;
  let capo = 0;
  let strum = '';
  for (const part of parts) {
    const { grid, sheet } = part;
    const base = before;
    before += sheet.bars.length;
    if (!grid || !sheet.bars.length) continue;
    const m = grid.meter ?? sheet.bars[0].beats.length ?? 4;
    for (let i = 0; i < sheet.bars.length; i++) {
      const at = barStart(grid, m, i);
      if (at < part.from - 0.05 || at >= part.to) continue;
      const joined = part.offset + at - part.from;
      if (times.length && joined <= times[times.length - 1]) continue;
      times.push(joined);
      bars.push(sheet.bars[i]);
      origin.push(base + i);
    }
    if (!meter) {
      meter = m;
      bpm = grid.bpm;
      capo = sheet.capo;
      strum = sheet.strum;
    }
  }
  if (!bars.length) return null;
  return { sheet: { capo, strum, bars }, grid: { bpm, start: times[0], bars: times, meter }, origin };
}

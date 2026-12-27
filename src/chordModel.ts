// A song's chords as bars of beats. A beat holds a chord name where the chord changes, else ''.
// Stored as one text: "|D . . .|Bm . G ." (bars start with "|", "." is no change).
import { isChordName, moveChord } from './guitar';

export type Bar = string[];
export const METERS = [3, 4, 6] as const;

export function parseChords(text: string): Bar[] {
  if (!text.startsWith('|')) return [];
  return text
    .slice(1)
    .split('|')
    .map((bar) => bar.trim().split(/\s+/).map((beat) => (isChordName(beat) ? beat : '')));
}

/** Empty bars at the end are dropped; a grid with no chords is an empty text. */
export function chordsText(bars: Bar[]): string {
  let end = bars.length;
  while (end && !bars[end - 1].some(Boolean)) end--;
  return bars
    .slice(0, end)
    .map((bar) => `|${bar.map((beat) => beat || '.').join(' ')}`)
    .join('');
}

export function moveBars(bars: Bar[], steps: number, flats: boolean): Bar[] {
  if (((steps % 12) + 12) % 12 === 0) return bars;
  return bars.map((bar) => bar.map((beat) => (beat ? moveChord(beat, steps, flats) : '')));
}

/** The same bars with another number of beats each; chords stay on their beat where it still exists. */
export function withMeter(bars: Bar[], beats: number): Bar[] {
  return bars.map((bar) => Array.from({ length: beats }, (_, i) => bar[i] ?? ''));
}

export interface Segment {
  name: string;
  beats: number;
  /** True at the start of a bar whose chord carries on from before. */
  held: boolean;
}

/** What each bar shows: its chord on beat 1, and every change on the beat where it happens. */
export function segmentsOf(bars: Bar[]): Segment[][] {
  let playing = '';
  return bars.map((bar) => {
    const segments: Segment[] = [];
    bar.forEach((beat, i) => {
      if (beat && (beat !== playing || i === 0)) segments.push({ name: beat, beats: 1, held: false });
      else if (i === 0) segments.push({ name: playing, beats: 1, held: true });
      else segments[segments.length - 1].beats++;
      if (beat) playing = beat;
    });
    return segments;
  });
}

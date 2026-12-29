// A song's chords: bars of beats (a beat holds a chord name where the chord changes, else ''),
// part names and the main strumming pattern. Stored as one text:
//   ^2               the capo the chord shapes are written for
//   {D.DU.UDU}       strumming: eight half-beats of D (down), U (up) or . (rest)
//   #Verse           names the part that starts at the next bar
//   |D . . .|Bm . G .
import { METERS } from './beats';
import { isChordName, moveChord } from './guitar';
import { fromWords } from './chordLegacy';
export { METERS };

export interface Bar {
  beats: string[];
  label: string;
}
export interface Sheet {
  capo: number;
  strum: string;
  bars: Bar[];
}
export const STRUM_PRESETS = [
  { name: 'Folk', steps: 'D.DU.UDU' },
  { name: 'Ballad', steps: 'D.D.DUDU' },
  { name: 'Steady', steps: 'DUDUDUDU' },
  { name: 'Slow', steps: 'D...D...' },
] as const;

const CAPO_LINE = /^\^(\d{1,2})$/;
const STRUM_LINE = /^\{([DU.]{8})\}$/;
const isBarLine = (line: string): boolean =>
  line.startsWith('|') &&
  line.slice(1).split('|').every((bar) => {
    const beats = bar.split(' ');
    return (METERS as readonly number[]).includes(beats.length) && beats.every((b) => b === '.' || isChordName(b));
  });

export function parseChords(text: string): Sheet {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  // Text saved by the earlier words-and-bars editor is turned into bars.
  if (!lines.every((l) => !l || /^[@#]/.test(l) || CAPO_LINE.test(l) || STRUM_LINE.test(l) || isBarLine(l))) return fromWords(text);
  const sheet: Sheet = { capo: 0, strum: '', bars: [] };
  let label = '';
  let listed: string[] = [];
  for (const line of lines) {
    if (line.startsWith('@')) listed = line.slice(1).split(/\s+/).filter(isChordName);
    else if (line.startsWith('^')) sheet.capo = Number(CAPO_LINE.exec(line)?.[1] ?? 0);
    else if (line.startsWith('#')) label = line.slice(1).trim();
    else if (line.startsWith('{')) sheet.strum = STRUM_LINE.exec(line)?.[1] ?? '';
    else if (line.startsWith('|')) {
      for (const bar of line.slice(1).split('|')) {
        sheet.bars.push({ label, beats: bar.split(' ').map((b) => (b === '.' ? '' : b)) });
        label = '';
      }
    }
  }
  return withListed(sheet, listed);
}

/** Songs saved with only a chord list (an earlier editor) get one bar per listed chord. */
export function withListed(sheet: Sheet, listed: string[]): Sheet {
  if (!sheet.bars.length) sheet.bars = listed.map((name) => ({ label: '', beats: [name, '', '', ''] }));
  return sheet;
}

/** Empty, unnamed bars at the end are dropped. A sheet with nothing on it is an empty text. */
export function chordsText({ capo, strum, bars }: Sheet): string {
  let end = bars.length;
  while (end && !bars[end - 1].beats.some(Boolean) && !bars[end - 1].label) end--;
  const lines = [strum ? `{${strum}}` : ''];
  let row = '';
  for (const bar of bars.slice(0, end)) {
    if (bar.label) {
      lines.push(row, `#${bar.label}`);
      row = '';
    }
    row += `|${bar.beats.map((b) => b || '.').join(' ')}`;
  }
  const body = [...lines, row].filter(Boolean);
  return (body.length && capo ? [`^${capo}`, ...body] : body).join('\n');
}

export function moveSheet(sheet: Sheet, steps: number, flats: boolean): Sheet {
  if (((steps % 12) + 12) % 12 === 0) return sheet;
  const move = (name: string): string => (name ? moveChord(name, steps, flats) : '');
  return { ...sheet, bars: sheet.bars.map((bar) => ({ ...bar, beats: bar.beats.map(move) })) };
}

/** The shapes to play with the capo on `capo` so they sound `steps` semitones above what was written. */
export function atCapo(sheet: Sheet, capo: number, steps: number, flats: boolean): Sheet {
  return { ...moveSheet(sheet, steps + sheet.capo - capo, flats), capo };
}

/** The same bars with another number of beats each; chords stay on their beat where it still exists. */
export function withMeter(bars: Bar[], beats: number): Bar[] {
  return bars.map((bar) => ({ ...bar, beats: Array.from({ length: beats }, (_, i) => bar.beats[i] ?? '') }));
}

/** The chords to draw diagrams for, in the order they appear. */
export function songChords({ bars }: Sheet): string[] {
  return [...new Set(bars.flatMap((bar) => bar.beats.filter(Boolean)))];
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
  return bars.map(({ beats }) => {
    const segments: Segment[] = [];
    beats.forEach((beat, i) => {
      if (beat && (beat !== playing || i === 0)) segments.push({ name: beat, beats: 1, held: false });
      else if (i === 0) segments.push({ name: playing, beats: 1, held: true });
      else segments[segments.length - 1].beats++;
      if (beat) playing = beat;
    });
    return segments;
  });
}

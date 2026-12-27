// Chords sit on words and last a number of bars; the Words and Bars views are both drawn from this.
// Stored as one text per song: "[D]First line [A:0.5]of the song", a blank line between verses.
import { isChordLine, isChordName, moveChord } from './guitar';

export interface Chord {
  name: string;
  /** Length in bars. */
  bars: number;
}
export interface Word {
  text: string;
  chords: Chord[];
  /** Strumming pattern from this word on. */
  strum?: string;
  /** A line that only names the next part of the song: "#Chorus". */
  label?: string;
  /** A line that lists the chords of the whole song: "@Am F C G". */
  list?: boolean;
}
/** A line of words; an empty line separates verses. */
export type Line = Word[];

export const LENGTHS = [0.5, 1, 2, 4] as const;
const MARKER = /\[([^\]\s:]+)(?::(\d+(?:\.\d+)?))?\]/g;

function parseLine(line: string): Line {
  const set = /^@\s*(.+)$/.exec(line.trim());
  if (set) return [{ text: '', chords: set[1].split(/\s+/).filter(isChordName).map((name) => ({ name, bars: 1 })), list: true }];
  const part = /^#\s*(.+)$/.exec(line.trim());
  if (part) return [{ text: '', chords: [], label: part[1].trim() }];
  const words: Line = [];
  let waiting: Chord[] = [];
  let strum = '';
  for (const piece of line.split(/\s+/).filter(Boolean)) {
    const text = piece
      .replace(MARKER, (all, name: string, bars?: string) => {
        if (!isChordName(name)) return all; // "[Chorus]" is a word
        waiting.push({ name, bars: Number(bars) || 1 });
        return '';
      })
      .replace(STRUM_MARK, (_all, pattern: string) => {
        strum = pattern;
        return '';
      });
    if (text) {
      words.push({ text, chords: waiting, ...(strum ? { strum } : {}) });
      waiting = [];
      strum = '';
    }
  }
  // Chords after the last word, or a line with no words at all (an intro).
  if (waiting.length || strum) words.push({ text: '', chords: waiting, ...(strum ? { strum } : {}) });
  return words;
}

/** Chords typed on their own line above the words (the first guitar mode) move onto the word below them. */
function fromChordLines(lines: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes('[') || !isChordLine(lines[i])) {
      out.push(lines[i]);
      continue;
    }
    const chords = [...lines[i].matchAll(/[^\s|,\-–]+/g)].filter((m) => isChordName(m[0]));
    const under = lines[i + 1];
    if (under === undefined || !under.trim() || isChordLine(under)) {
      out.push(chords.map((m) => `[${m[0]}]`).join(' '));
      continue;
    }
    const starts = [...under.matchAll(/\S+/g)].map((m) => ({ from: m.index, to: m.index + m[0].length, text: `${m[0]}`, marks: '' }));
    let after = '';
    for (const chord of chords) {
      const word = starts.find((w) => chord.index < w.to);
      if (word) word.marks += `[${chord[0]}]`;
      else after += ` [${chord[0]}]`;
    }
    out.push(starts.map((w) => w.marks + w.text).join(' ') + after);
    i++;
  }
  return out;
}

/** A strumming pattern sits on a word like a chord: "{D.DU.UDU}" is eight half-beats of D (down), U (up) or . (rest). */
export const STRUM_PRESETS = [
  { name: 'Folk', steps: 'D.DU.UDU' },
  { name: 'Ballad', steps: 'D.D.DUDU' },
  { name: 'Steady', steps: 'DUDUDUDU' },
  { name: 'Slow', steps: 'D...D...' },
] as const;
const STRUM_MARK = /\{([DU.]{8})\}/g;

export function parseChords(text: string): Line[] {
  return fromChordLines(text.replace(/\r\n?/g, '\n').split('\n')).map(parseLine);
}

export function chordsText(lines: Line[]): string {
  return lines
    .map((line) => line.map((word) => word.list ? `@${word.chords.map((c) => c.name).join(' ')}` : (word.label ? `#${word.label}` : '') + (word.strum ? `{${word.strum}}` : '') + word.chords.map((c) => `[${c.name}${c.bars === 1 ? '' : `:${c.bars}`}]`).join('') + word.text).join(' '))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '');
}

export function moveLines(lines: Line[], steps: number, flats: boolean): Line[] {
  if (((steps % 12) + 12) % 12 === 0) return lines;
  return lines.map((line) => line.map((word) => ({ ...word, chords: word.chords.map((c) => ({ ...c, name: moveChord(c.name, steps, flats) })) })));
}

/** The chords listed for the whole song, in the order they were added. */
export function songChords(lines: Line[]): string[] {
  return lines.flat().find((word) => word.list)?.chords.map((c) => c.name) ?? [];
}

export function hasChords(lines: Line[]): boolean {
  return lines.some((line) => line.some((word) => word.chords.length > 0));
}

export interface Slot {
  name: string;
  /** Share of the bar, 0 to 1. */
  size: number;
  /** True when the chord carries on from the bar before. */
  held: boolean;
}

/** Each verse as a list of 4-bar rows' bars: chords fill bars one after another, split where they cross one. */
export interface Part {
  label: string;
  bars: Slot[][];
}
export function barsOf(lines: Line[]): Part[] {
  const verses: Part[] = [];
  let label = '';
  let bars: Slot[][] = [];
  let free = 0;
  const close = (): void => {
    if (bars.length) verses.push({ label, bars });
    if (bars.length) label = '';
    bars = [];
    free = 0;
  };
  for (const line of lines) {
    if (!line.length) {
      close();
      continue;
    }
    if (line[0]?.list) continue;
    if (line[0]?.label) {
      close();
      label = line[0].label;
      continue;
    }
    for (const word of line) {
      for (const chord of word.chords) {
        let left = chord.bars;
        let held = false;
        while (left > 0) {
          if (free === 0) {
            bars.push([]);
            free = 1;
          }
          const size = Math.min(free, left);
          bars[bars.length - 1].push({ name: chord.name, size, held });
          free -= size;
          left -= size;
          held = true;
        }
      }
    }
  }
  close();
  return verses;
}

// The chords heard in each song, remembered on this phone, and the bars they make on the song's beat.
import { heardMatchesAudio, gridMatchesAudio, mergeHeard, type AnalysisHeard } from './analysisSchema';
import { songAudioSignature, type SignatureSong } from './audioSignature';
import { barStart, readGrid, type Grid } from './beats';
import { heardBars } from './chordListen';
import { parseChords, type Sheet } from './chordModel';
import { moveChord } from './guitar';
import type { ChordSheet, Song } from './types';

export type HeardEntry = AnalysisHeard;

const KEY = 'orpheus.heard';
function readAll(): Record<string, HeardEntry> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, HeardEntry>;
  } catch {
    return {};
  }
}

export const readHeard = (id: string): HeardEntry | null => readAll()[id] ?? null;

/** Saves heard chords unless a better source already covers the same audio. Returns whether it was saved. */
export function writeHeard(id: string, entry: HeardEntry | null): boolean {
  try {
    const all = readAll();
    if (entry) {
      const next = mergeHeard(all[id], entry);
      if (!next || next === all[id]) return false;
      all[id] = next;
    } else delete all[id];
    localStorage.setItem(KEY, JSON.stringify(all));
    return true;
  } catch {
    // the chords will just be heard again next time
    return false;
  }
}

/** Every bar start of a recording `seconds` long, and the end of the last bar. */
export function barTimes(grid: Grid, meter: number, seconds: number): number[] {
  const times = [barStart(grid, meter, 0)];
  // a last bar that is mostly past the end is not a bar
  for (let i = 1; times[i - 1] + (barStart(grid, meter, i) - times[i - 1]) / 2 < seconds; i++) times.push(barStart(grid, meter, i));
  return times;
}

type SheetSong = Pick<Song, 'id' | 'tonic' | 'audioTonic'> & Partial<SignatureSong>;

/** The saved chords of a song, or else the heard ones, with the key they are written in. */
export function currentSheet(song: SheetSong, entry: ChordSheet | undefined, flats: boolean): { sheet: Sheet; tonic: number | null; heard: boolean } {
  if (entry) return { sheet: parseChords(entry.text), tonic: entry.tonic, heard: false };
  const signature = song.duration !== undefined ? songAudioSignature(song) : undefined;
  const heard = heardSheet(song.id, flats, signature);
  // heard chords are in the key of the recording
  return { sheet: heard ?? parseChords(''), tonic: song.audioTonic ?? song.tonic, heard: !!heard };
}

/** The song's heard chords as bars, in the key of the recording. Null until both beat and chords are known. */
export function heardSheet(id: string, flats = false, signature?: string): Sheet | null {
  const grid = readGrid(id);
  const entry = readHeard(id);
  if (!grid || !entry || !heardMatchesAudio(entry, signature) || !gridMatchesAudio(grid, signature)) return null;
  const meter = grid.meter ?? 4;
  const bars = heardBars(entry.heard, barTimes(grid, meter, entry.seconds), meter, entry.seconds);
  return bars.some((bar) => bar.some(Boolean)) ? { capo: 0, strum: '', bars: bars.map((beats) => ({ label: '', beats: beats.map((c) => (c ? moveChord(c, 0, flats) : '')) })) } : null;
}

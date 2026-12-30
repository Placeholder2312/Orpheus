/**
 * Songs linked by "Transition into the next song" are played as one. Pure logic only:
 * which songs belong together, where each part starts, and how much the phone should load.
 */
import { partKey, PART_ORDER, type PartKind } from './parts';
import type { Medley, Song } from './types';

/** Longer chains open song by song: joining them would need too much memory. */
export const MAX_CHAIN = 4;
/** Medley audio is decoded as mono at this rate: about a third of the memory of stereo 48 kHz. */
export const MEDLEY_RATE = 32000;
/** Above this much decoded audio only one recording is loaded at a time. */
export const FULL_LIMIT_BYTES = 200e6;

export function chainFor(songs: readonly Song[], songId: string): Song[] | null {
  let first = songs.findIndex((song) => song.id === songId);
  if (first < 0) return null;
  while (first > 0 && songs[first - 1].transition) first--;
  let last = first;
  while (songs[last].transition && last < songs.length - 1) last++;
  const chain = songs.slice(first, last + 1);
  if (chain.length < 2 || chain.length > MAX_CHAIN) return null;
  return chain.every((song) => PART_ORDER.some((kind) => partKey(song, kind))) ? chain : null;
}

export function medleyId(chain: readonly Pick<Song, 'id'>[]): string {
  return chain.map((song) => song.id).join('+');
}

/** Recordings that every song has, so one can be chosen for the whole medley. */
export function sharedParts(chain: readonly Song[]): PartKind[] {
  return PART_ORDER.filter((kind) => chain.every((song) => partKey(song, kind)));
}

/** The joined recording, only when it is complete and its marks fit the chain. */
export function joinedAudio(medley: Medley | undefined, chain: readonly Song[]): NonNullable<Medley['audio']> | null {
  const audio = medley?.audio;
  if (!audio || !PART_ORDER.some((kind) => audio[kind])) return null;
  if (audio.marks.length !== chain.length - 1) return null;
  let previous = 0;
  for (const mark of audio.marks) {
    if (!(mark.start > previous && mark.next >= mark.start && mark.next < audio.duration)) return null;
    previous = mark.next;
  }
  return audio;
}

/**
 * How long each song of a Mashup lasts in the show when a joined recording is used: from where its part starts
 * in that recording to where the next one starts, so the parts add up to the recording's own length.
 * Songs not in such a Mashup are left out; their own length applies.
 */
export function joinedLengths(songs: readonly Song[], medleys: Record<string, Medley> | undefined): Map<string, number> {
  const lengths = new Map<string, number>();
  for (const song of songs) {
    if (lengths.has(song.id)) continue;
    const chain = chainFor(songs, song.id);
    if (!chain || chain[0].id !== song.id) continue;
    const audio = joinedAudio(medleys?.[medleyId(chain)], chain);
    if (!audio) continue;
    let from = 0;
    chain.forEach((part, i) => {
      const to = i < audio.marks.length ? audio.marks[i].next : audio.duration;
      lengths.set(part.id, Math.max(0, to - from));
      from = to;
    });
  }
  return lengths;
}

/** A change between two songs: the transition begins at `start`, the next song at `next` (seconds). */
export interface Mark {
  start: number;
  next: number;
}

export function sectionAt(marks: readonly Mark[], time: number): { song: number; inChange: boolean } {
  let song = 0;
  while (song < marks.length && time >= marks[song].next) song++;
  return { song, inChange: song < marks.length && time >= marks[song].start };
}

/** Automatic key change from each song's start: its recording offset plus the singer's change to that song alone. */
export function keyPlan(marks: readonly Mark[], base: readonly number[], offsets: readonly number[]): { at: number; shift: number }[] {
  return [0, ...marks.map((mark) => mark.next)].map((at, i) => ({ at, shift: (base[i] ?? 0) + (offsets[i] ?? 0) }));
}

export function decodedBytes(seconds: number, recordings: number): number {
  return Math.max(0, seconds) * MEDLEY_RATE * 4 * Math.max(0, recordings);
}

/** 0: every recording with a mixer. 1: one recording at a time. 2: give up and open songs one by one. */
export type MemoryLevel = 0 | 1 | 2;

export function memoryLevel(options: { seconds: number; recordings: number; deviceMemory?: number; failures: number }): MemoryLevel {
  const { seconds, recordings, deviceMemory, failures } = options;
  let level = Math.min(2, Math.max(0, failures));
  const small = deviceMemory !== undefined && deviceMemory <= 2;
  if (level === 0 && recordings > 1 && (small || decodedBytes(seconds, recordings) > FULL_LIMIT_BYTES)) level = 1;
  return level as MemoryLevel;
}

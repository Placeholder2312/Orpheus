import { keyName, SCALE_STEPS, shiftKey, type KeyGuess, type KeyMode } from './key';
import type { Accidentals, Song } from './types';

const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
export const SHIFT_STORAGE_PREFIX = 'orpheus.shift.';
/** Generous safety bound (3 octaves each way); effectively no limit for singing use. */
export const MIN_SHIFT = -36;
export const MAX_SHIFT = 36;

export function clampShift(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(MIN_SHIFT, Math.min(MAX_SHIFT, Math.round(value)));
}

export function getStoredShift(songId: string): number {
  try {
    const raw = localStorage.getItem(SHIFT_STORAGE_PREFIX + songId);
    const parsed = raw === null ? 0 : Number(raw);
    return clampShift(parsed);
  } catch {
    return 0;
  }
}

export function storeShift(songId: string, shift: number): void {
  try {
    const clamped = clampShift(shift);
    if (clamped === 0) localStorage.removeItem(SHIFT_STORAGE_PREFIX + songId);
    else localStorage.setItem(SHIFT_STORAGE_PREFIX + songId, String(clamped));
  } catch {
    // storage can be unavailable; the in-memory shift still works
  }
}

export function keyLabel(key: KeyGuess, accidentals: Accidentals = 'sharp'): string {
  if (accidentals === 'flat') {
    const pc = ((Math.round(key.tonic) % 12) + 12) % 12;
    return `${FLAT_NAMES[pc]} ${key.mode}`;
  }
  return keyName(key);
}

export function songKey(song: Pick<Song, 'tonic' | 'mode'>): KeyGuess | null {
  if (song.tonic === null || song.mode === null) return null;
  return { tonic: song.tonic, mode: song.mode };
}

export function songKeyLabel(song: Pick<Song, 'tonic' | 'mode'>, accidentals: Accidentals): string {
  const key = songKey(song);
  return key ? keyLabel(key, accidentals) : 'No key';
}

export type KeyRelation = 'unset' | 'match' | 'relative-major' | 'relative-minor' | 'different';

export interface KeyComparison {
  relation: KeyRelation;
  /** True when the detected key differs from the key the user set. */
  mismatch: boolean;
  note: string;
}

/**
 * Compares an analysis guess with the key the user set and explains the
 * relative-major/minor case, the most common false alarm.
 */
export function describeKeyComparison(
  detected: KeyGuess,
  setKey: KeyGuess | null,
  accidentals: Accidentals = 'sharp',
): KeyComparison {
  if (!setKey) return { relation: 'unset', mismatch: false, note: '' };
  const detectedTonic = ((Math.round(detected.tonic) % 12) + 12) % 12;
  const setTonic = ((Math.round(setKey.tonic) % 12) + 12) % 12;
  if (detectedTonic === setTonic && detected.mode === setKey.mode) {
    return { relation: 'match', mismatch: false, note: 'Matches the key you set.' };
  }
  const detectedLabel = keyLabel({ tonic: detectedTonic, mode: detected.mode }, accidentals);
  const setLabel = keyLabel({ tonic: setTonic, mode: setKey.mode }, accidentals);
  const relativeMode: KeyMode = setKey.mode === 'minor' ? 'major' : 'minor';
  const relativeTonic = (setTonic + (setKey.mode === 'minor' ? 3 : 9)) % 12;
  if (detectedTonic === relativeTonic && detected.mode === relativeMode) {
    const relativeName = relativeMode === 'major' ? 'relative major' : 'relative minor';
    return {
      relation: relativeMode === 'major' ? 'relative-major' : 'relative-minor',
      mismatch: true,
      note: `Analysis says ${detectedLabel}, you set ${setLabel} — that's the ${relativeName}, a common false alarm.`,
    };
  }
  return {
    relation: 'different',
    mismatch: true,
    note: `Analysis says ${detectedLabel}, you set ${setLabel}.`,
  };
}

export function shiftedKeyFor(
  song: Pick<Song, 'tonic' | 'mode'>,
  shift: number,
): KeyGuess | null {
  const key = songKey(song);
  return key ? shiftKey(key, clampShift(shift)) : null;
}

export function isInKey(midi: number, key: KeyGuess): boolean {
  const pitchClass = ((Math.round(midi) % 12) + 12) % 12;
  const relative = ((pitchClass - key.tonic) % 12 + 12) % 12;
  return SCALE_STEPS[key.mode].includes(relative);
}

export const POSITION_STORAGE_PREFIX = 'orpheus.pos.';
export const POSITION_MAX_AGE_MS = 6 * 60 * 60 * 1000;

/** Where playback stopped for a song, so it can resume after a visit to the pitch screen. */
export function getStoredPosition(songId: string, duration: number, now = Date.now()): number {
  try {
    const raw = localStorage.getItem(POSITION_STORAGE_PREFIX + songId);
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as { t?: unknown; at?: unknown };
    const t = typeof parsed.t === 'number' ? parsed.t : 0;
    const at = typeof parsed.at === 'number' ? parsed.at : 0;
    if (!Number.isFinite(t) || t <= 0 || now - at > POSITION_MAX_AGE_MS) return 0;
    if (duration > 0 && t >= duration - 1) return 0;
    return t;
  } catch {
    return 0;
  }
}

export function storePosition(songId: string, seconds: number, duration: number, now = Date.now()): void {
  try {
    const nearStart = !Number.isFinite(seconds) || seconds < 1;
    const nearEnd = duration > 0 && seconds >= duration - 1;
    if (nearStart || nearEnd) localStorage.removeItem(POSITION_STORAGE_PREFIX + songId);
    else localStorage.setItem(POSITION_STORAGE_PREFIX + songId, JSON.stringify({ t: seconds, at: now }));
  } catch {
    // storage can be unavailable; playback still works
  }
}

/**
 * Semitones the audio must move to reach the performance key when the MP3 is recorded in a
 * different key (shortest way, -5 to +6). Zero when the song has no separate audio key.
 */
export function baseShift(song: Pick<Song, 'tonic' | 'audioTonic'>): number {
  if (song.tonic === null || song.tonic === undefined) return 0;
  if (song.audioTonic === null || song.audioTonic === undefined) return 0;
  const distance = (((song.tonic - song.audioTonic) % 12) + 12) % 12;
  return distance > 6 ? distance - 12 : distance;
}

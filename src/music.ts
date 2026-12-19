import { keyName, SCALE_STEPS, shiftKey, type KeyGuess } from './key';
import type { Accidentals, Song } from './types';

const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
export const SHIFT_STORAGE_PREFIX = 'orpheus.shift.';
export const MIN_SHIFT = -4;
export const MAX_SHIFT = 4;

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

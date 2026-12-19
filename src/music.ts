import { keyName, type KeyGuess } from './key';
import type { Accidentals, Song } from './types';

const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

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

import type { ReferenceSong, ReferenceTrack, Song } from './types';

/** Largest name or title kept for a reference song or its track. */
export const MAX_REFERENCE_TITLE = 200;
export const MAX_REFERENCE_TRACK_NAME = 80;
export const MAX_REFERENCE_LYRICS = 20000;

function cleanTrack(raw: unknown, index: number): ReferenceTrack | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.key !== 'string' || !value.key.trim()) return null;
  const name = typeof value.name === 'string' && value.name.trim()
    ? value.name.trim().slice(0, MAX_REFERENCE_TRACK_NAME)
    : `Track ${index + 1}`;
  return { name, key: value.key.trim() };
}

/**
 * Reads a stored reference list. Returns null for any malformed document so callers can
 * fail closed instead of silently replacing a damaged list with an empty one.
 */
export function parseReferences(raw: unknown): ReferenceSong[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ReferenceSong[] = [];
  const ids = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const value = item as Record<string, unknown>;
    if (typeof value.id !== 'string' || !value.id.trim() || value.id.length > 200) return null;
    const id = value.id.trim();
    if (ids.has(id)) return null;
    ids.add(id);
    if (!Array.isArray(value.tracks) || !value.tracks.length) return null;
    const tracks: ReferenceTrack[] = [];
    for (const [i, track] of value.tracks.entries()) {
      const clean = cleanTrack(track, i);
      if (!clean) return null;
      tracks.push(clean);
    }
    const title = typeof value.title === 'string' ? value.title.trim().slice(0, MAX_REFERENCE_TITLE) : '';
    const tonic =
      typeof value.tonic === 'number' && Number.isInteger(value.tonic) && value.tonic >= 0 && value.tonic <= 11
        ? value.tonic
        : null;
    const audioTonic =
      tonic !== null &&
      typeof value.audioTonic === 'number' &&
      Number.isInteger(value.audioTonic) &&
      value.audioTonic >= 0 &&
      value.audioTonic <= 11 &&
      value.audioTonic !== tonic
        ? value.audioTonic
        : null;
    const mode = tonic !== null && (value.mode === 'major' || value.mode === 'minor') ? value.mode : null;
    const duration =
      typeof value.duration === 'number' && Number.isFinite(value.duration) && value.duration > 0
        ? Math.round(value.duration * 1000) / 1000
        : 0;
    const lyrics = typeof value.lyrics === 'string' ? value.lyrics.slice(0, MAX_REFERENCE_LYRICS) : '';
    out.push({ id, title, tracks, duration, tonic, audioTonic, mode, lyrics });
  }
  return out;
}

/** Shapes a reference song like a Song for the shared song page pieces that only read key, title and lyrics. */
export function referenceToSong(reference: ReferenceSong): Song {
  return {
    id: reference.id,
    title: reference.title,
    singers: [],
    tonic: reference.tonic,
    audioTonic: reference.audioTonic ?? null,
    mode: reference.mode,
    instrumental: reference.tracks[0]?.key ?? '',
    // the first three tracks are the backing, vocals and guitar recordings, on the song page and for Process songs
    vocals: reference.tracks[1]?.key ?? '',
    guitar: reference.tracks[2]?.key ?? '',
    duration: reference.duration,
    lyrics: reference.lyrics,
    transition: false,
  };
}

/** Every audio key a reference song keeps, including extra takes. */
export function referenceAudioKeys(reference: Pick<ReferenceSong, 'tracks'>): string[] {
  const keys: string[] = [];
  for (const track of reference.tracks) {
    if (track.key && !keys.includes(track.key)) keys.push(track.key);
  }
  return keys;
}

/** Track name with a fallback for entries saved before names were required. */
export function referenceTrackName(reference: Pick<ReferenceSong, 'tracks'>, index: number): string {
  return reference.tracks[index]?.name?.trim() || `Track ${index + 1}`;
}

/** The set with reference songs listed too, so Process songs works out their beats and chords. */
export function withReferences<T extends { later?: Song[] }>(set: T, references: readonly ReferenceSong[]): T {
  return { ...set, later: [...(set.later ?? []), ...references.map(referenceToSong)] };
}

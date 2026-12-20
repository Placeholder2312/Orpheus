import type { Song } from './types';

/** The audio files a song can have. The order here is the order everywhere in the app. */
export type PartKind = 'vocals' | 'guitar' | 'track';

export const PART_ORDER: readonly PartKind[] = ['vocals', 'guitar', 'track'];

export const PART_LABEL: Record<PartKind, string> = {
  vocals: 'Vocals',
  guitar: 'Guitar',
  track: 'Track',
};

/** The one part every song needs. Guitar and track may be left empty. */
export const REQUIRED_PART: PartKind = 'vocals';

export const OPTIONAL_PARTS: readonly PartKind[] = ['guitar', 'track'];

type PartSource = Pick<Song, 'instrumental' | 'vocals' | 'guitar'>;

/** Stored audio key for one part, or an empty string when the song has none. */
export function partKey(song: PartSource, kind: PartKind): string {
  if (kind === 'track') return song.instrumental ?? '';
  if (kind === 'vocals') return song.vocals ?? '';
  return song.guitar ?? '';
}

/** Parts a song actually has, in display order (Vocals, Guitar, Track). */
export function partsOf(song: PartSource): PartKind[] {
  return PART_ORDER.filter((kind) => partKey(song, kind) !== '');
}

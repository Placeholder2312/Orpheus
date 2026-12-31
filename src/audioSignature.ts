// Which audio an automatic analysis belongs to: the chosen part keys and the mix policy.
import { audioSignatureFor } from './analysisSchema';
import type { Medley, OrpheusSet, Song } from './types';

export type SignatureSong = Pick<Song, 'instrumental' | 'vocals' | 'guitar' | 'duration'>;

export function songAudioSignature(song: Partial<SignatureSong>): string {
  return audioSignatureFor({
    track: song.instrumental,
    guitar: song.guitar,
    vocals: song.vocals,
    duration: song.duration,
  });
}

export function medleyAudioSignature(audio: Pick<NonNullable<Medley['audio']>, 'track' | 'guitar' | 'vocals' | 'duration'>): string {
  return audioSignatureFor({
    track: audio.track,
    guitar: audio.guitar,
    vocals: audio.vocals,
    duration: audio.duration,
  });
}

/** The signature for a song id, whether it is a song or a Mashup's joined recording. */
export function analysisAudioFor(set: Pick<OrpheusSet, 'songs' | 'later' | 'community' | 'medleys'>, id: string): string | undefined {
  const song = [...set.songs, ...(set.community ?? []), ...(set.later ?? [])].find((item) => item.id === id);
  if (song) return songAudioSignature(song);
  const audio = set.medleys?.[id]?.audio;
  return audio ? medleyAudioSignature(audio) : undefined;
}

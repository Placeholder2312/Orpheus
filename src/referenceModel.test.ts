import { describe, expect, it } from 'vitest';
import type { Song } from './types';
import { parseReferences, referenceAudioKeys, referenceToSong, referenceTrackName, withReferences } from './referenceModel';

const base = {
  id: 'ref-1',
  title: 'Reference take',
  tracks: [
    { name: 'Guitar', key: 'audio/a-12345678.mp3' },
    { name: 'Keys', key: 'audio/b-12345678.mp3' },
  ],
  duration: 123.4567,
  tonic: 2,
  audioTonic: 4,
  mode: 'minor',
  lyrics: 'notes',
};

describe('reference song model', () => {
  it('keeps named tracks and key fields', () => {
    expect(parseReferences([base])).toEqual([
      { ...base, duration: 123.457 },
    ]);
  });

  it('rejects damaged documents rather than dropping them', () => {
    expect(parseReferences({})).toBeNull();
    expect(parseReferences([{ ...base, tracks: [] }])).toBeNull();
    expect(parseReferences([{ ...base, tracks: [{ name: 'No key' }] }])).toBeNull();
    expect(parseReferences([base, base])).toBeNull();
    expect(parseReferences([{ ...base, id: '' }])).toBeNull();
  });

  it('uses the first track for shared song helpers and lists every audio key', () => {
    const [reference] = parseReferences([base])!;
    expect(referenceToSong(reference).instrumental).toBe('audio/a-12345678.mp3');
    expect(referenceToSong(reference).singers).toEqual([]);
    expect(referenceAudioKeys(reference)).toEqual(['audio/a-12345678.mp3', 'audio/b-12345678.mp3']);
    expect(referenceTrackName(reference, 1)).toBe('Keys');
    expect(referenceTrackName(reference, 9)).toBe('Track 10');
  });
});

describe('Process songs', () => {
  it('lists reference songs with their first three tracks', () => {
    const reference = { id: 'r1', title: 'Ref', tonic: 2, audioTonic: null, mode: 'major' as const, duration: 5, lyrics: '', tracks: ['a', 'b', 'c', 'd'].map((key) => ({ name: key, key })) };
    const [song] = withReferences<{ later: Song[] }>({ later: [] }, [reference]).later;
    expect([song.id, song.instrumental, song.vocals, song.guitar]).toEqual(['r1', 'a', 'b', 'c']);
  });
});

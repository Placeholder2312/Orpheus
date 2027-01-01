import { describe, expect, it } from 'vitest';
import { parseReferences, referenceAudioKeys, referenceToSong, referenceTrackName } from './referenceModel';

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

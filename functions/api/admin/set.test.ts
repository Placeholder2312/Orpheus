import { describe, expect, it } from 'vitest';
import { validateSet } from './set';

function song(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 's1',
    title: 'Song',
    singers: ['Alex'],
    tonic: 9,
    mode: 'minor',
    instrumental: 'audio/track-aaaaaaaa.mp3',
    duration: 12,
    ...extra,
  };
}

describe('validateSet', () => {
  it('accepts and trims vocals like the instrumental key', () => {
    const result = validateSet({
      accidentals: 'sharp',
      a4: 440,
      songs: [song({ vocals: '  audio/vocals-bbbbbbbb.mp3  ' })],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.songs[0].vocals).toBe('audio/vocals-bbbbbbbb.mp3');
      expect(result.songs[0].instrumental).toBe('audio/track-aaaaaaaa.mp3');
    }
  });

  it('accepts and trims a guitar key, and defaults it to empty', () => {
    const withGuitar = validateSet({
      accidentals: 'sharp',
      songs: [song({ guitar: '  audio/guitar-cccccccc.mp3 ' })],
    });
    expect(withGuitar.ok).toBe(true);
    if (withGuitar.ok) expect(withGuitar.songs[0].guitar).toBe('audio/guitar-cccccccc.mp3');
    const legacy = validateSet({ accidentals: 'sharp', songs: [song()] });
    expect(legacy.ok).toBe(true);
    if (legacy.ok) expect(legacy.songs[0].guitar).toBe('');
  });

  it('rejects a non-string guitar value', () => {
    const result = validateSet({ accidentals: 'sharp', songs: [song({ guitar: 5 })] });
    expect(result).toEqual({ ok: false, error: 'Song 0 guitar must be a string.' });
  });

  it('defaults missing vocals to an empty string for legacy songs', () => {
    const result = validateSet({ accidentals: 'sharp', songs: [song()] });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.songs[0].vocals).toBe('');
  });

  it('rejects a non-string vocals value', () => {
    const result = validateSet({ accidentals: 'sharp', songs: [song({ vocals: 42 })] });
    expect(result).toEqual({ ok: false, error: 'Song 0 vocals must be a string.' });
  });
});

describe('song ids', () => {
  const base = { accidentals: 'sharp', a4: 440 };
  const one = (id: string) => ({ id, title: 'T', singers: [], tonic: null, mode: null, instrumental: '', vocals: 'audio/v.mp3', duration: 10 });
  it('rejects a repeated id and a plus sign, and accepts ordinary ids', () => {
    expect(validateSet({ ...base, songs: [one('a'), one('a')] }).ok).toBe(false);
    expect(validateSet({ ...base, songs: [one('a+b')] }).ok).toBe(false);
    expect(validateSet({ ...base, songs: [one('a'), one('b-2')] }).ok).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import {
  chooseMp3Key,
  choosePerformanceKey,
  draftKeysFromSong,
  storedAudioTonic,
} from './adminView';

const saved = (tonic: number | null, audioTonic: number | null) => ({ tonic, audioTonic });

describe('song key mapping', () => {
  it('stores no MP3 key when it is the same as the performance key', () => {
    expect(storedAudioTonic(4, null)).toBeNull();
    expect(storedAudioTonic(4, 4)).toBeNull();
    expect(chooseMp3Key({ tonic: 4, audioTonic: null }, '4')).toEqual({
      tonic: 4,
      audioTonic: null,
      clearPerformanceSelect: true,
    });
    expect(choosePerformanceKey({ tonic: 4, audioTonic: null }, '')).toEqual({
      tonic: 4,
      audioTonic: null,
    });
  });

  it('keeps a different MP3 key and performance key apart', () => {
    expect(storedAudioTonic(2, 5)).toBe(5);
    const mp3 = chooseMp3Key({ tonic: null, audioTonic: null }, '5');
    expect(mp3).toEqual({
      tonic: 5,
      audioTonic: null,
      clearPerformanceSelect: true,
    });
    const both = choosePerformanceKey(mp3, '2');
    expect(both).toEqual({ tonic: 2, audioTonic: 5 });
    expect(choosePerformanceKey({ tonic: 2, audioTonic: 5 }, '')).toEqual({
      tonic: 5,
      audioTonic: null,
    });
    expect(chooseMp3Key(both, '7')).toEqual({
      tonic: 2,
      audioTonic: 7,
      clearPerformanceSelect: false,
    });
  });

  it('reopens a saved song with MP3 key = audioTonic ?? tonic and performance key = tonic', () => {
    const song = saved(2, 5);
    const reopened = draftKeysFromSong(song);
    expect(reopened.tonic).toBe(song.tonic);
    expect(reopened.audioTonic ?? reopened.tonic).toBe(song.audioTonic ?? song.tonic);
    expect(reopened).toEqual({ tonic: 2, audioTonic: 5 });
    expect(draftKeysFromSong(saved(2, null))).toEqual({ tonic: 2, audioTonic: null });
  });
});

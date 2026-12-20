import { afterEach, describe, expect, it, vi } from 'vitest';
import { clampVolume, readMix, volumeToGain, writeMix } from './mix';

describe('mix levels', () => {
  it('maps 0-100 percent onto a 0-1 gain', () => {
    expect(volumeToGain(0)).toBe(0);
    expect(volumeToGain(50)).toBe(0.5);
    expect(volumeToGain(100)).toBe(1);
    expect(volumeToGain(33.6)).toBe(0.34);
  });

  it('clamps out-of-range and invalid values', () => {
    expect(clampVolume(-20)).toBe(0);
    expect(clampVolume(150)).toBe(100);
    expect(clampVolume(Number.NaN)).toBe(100);
    expect(clampVolume('42')).toBe(42);
    expect(clampVolume('')).toBe(100);
    expect(clampVolume(null)).toBe(100);
    expect(clampVolume(undefined)).toBe(100);
    expect(clampVolume({})).toBe(100);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('persists levels per song and recovers from broken storage', () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    writeMix('song-a', { track: 30.4, vocals: 65.6 });
    writeMix('song-b', { track: 80, vocals: 120 });
    expect(readMix('song-a')).toEqual({ track: 30, vocals: 66 });
    expect(readMix('song-b')).toEqual({ track: 80, vocals: 100 });
    expect(readMix('song-c')).toEqual({ track: 100, vocals: 100 });
    stored.set('orpheus.mix.broken', '{not json');
    expect(readMix('broken')).toEqual({ track: 100, vocals: 100 });
  });
});

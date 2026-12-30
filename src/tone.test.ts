import { describe, expect, it } from 'vitest';
import { shiftedKeyFor } from './music';
import { PARK_SECONDS, RELEASE_TIME_CONSTANT, rootFrequency, rootNoteName, sampleRate, toneHarmonics } from './tone';

describe('pitch pipe root note', () => {
  it('tunes frequencies from A4 with C = 0', () => {
    expect(rootFrequency(0, 440)).toBeCloseTo(261.63, 2);
    expect(rootFrequency(9, 440)).toBeCloseTo(440, 2);
    expect(rootFrequency(11, 440)).toBeCloseTo(493.88, 2);
  });

  it('supports a different A4 reference', () => {
    expect(rootFrequency(0, 432)).toBeCloseTo(256.87, 2);
  });

  it('spells the shifted root using the accidentals setting', () => {
    const aMinor = { tonic: 9, mode: 'minor' as const };
    const upThree = shiftedKeyFor(aMinor, 3)!;
    expect(rootNoteName(upThree.tonic, 'sharp')).toBe('C');
    expect(rootNoteName(upThree.tonic, 'flat')).toBe('C');

    const upOne = shiftedKeyFor(aMinor, 1)!;
    expect(rootNoteName(upOne.tonic, 'flat')).toBe('B♭');
    expect(rootNoteName(upOne.tonic, 'sharp')).toBe('A#');
  });
});

describe('tone shape', () => {
  it('keeps a strong fundamental with soft overtones, none louder than the note itself', () => {
    const terms = toneHarmonics();
    expect(terms[1]).toBe(1);
    expect(terms.slice(2).every((term, i, all) => term > 0 && term < 0.5 && (i === 0 || term < all[i - 1]))).toBe(true);
  });

  it('releases smoothly: the tail is silent long before the parked oscillator is removed', () => {
    expect(Math.exp(-PARK_SECONDS / RELEASE_TIME_CONSTANT)).toBeLessThan(1e-9);
  });
});

describe('sampleRate', () => {
  it('plays the recording as is at its own Sa and folds other keys within half an octave', () => {
    expect(sampleRate(131.3)).toBeCloseTo(1, 5);
    expect(sampleRate(262.6)).toBeCloseTo(1, 5);
    for (const hz of [98, 110, 146.8, 196, 261.6, 392, 493.9]) {
      const rate = sampleRate(hz);
      expect(rate).toBeGreaterThanOrEqual(Math.SQRT1_2 - 1e-9);
      expect(rate).toBeLessThanOrEqual(Math.SQRT2 + 1e-9);
    }
  });
});

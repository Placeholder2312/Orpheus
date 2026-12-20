import { describe, expect, it } from 'vitest';
import { shiftedKeyFor } from './music';
import { PARK_SECONDS, RELEASE_TIME_CONSTANT, rootFrequency, rootNoteName, toneHarmonics } from './tone';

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
  it('is a pure sine: only the fundamental', () => {
    expect(toneHarmonics()).toEqual([0, 1]);
  });

  it('releases smoothly: the tail is silent long before the parked oscillator is removed', () => {
    expect(Math.exp(-PARK_SECONDS / RELEASE_TIME_CONSTANT)).toBeLessThan(1e-9);
  });
});

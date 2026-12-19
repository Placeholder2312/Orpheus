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
  it('keeps the fundamental strongest and adds odd harmonics only', () => {
    const terms = toneHarmonics();
    expect(terms[0]).toBe(0);
    expect(terms[1]).toBe(1);
    expect(terms[2]).toBe(0);
    expect(terms[3]).toBeCloseTo(1 / 3, 6);
    expect(Math.max(...terms)).toBe(terms[1]);
  });

  it('releases smoothly: the tail is silent long before the parked oscillator is removed', () => {
    expect(Math.exp(-PARK_SECONDS / RELEASE_TIME_CONSTANT)).toBeLessThan(1e-9);
  });
});

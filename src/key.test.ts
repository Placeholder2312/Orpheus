import { describe, expect, it } from 'vitest';
import { keyName, shiftKey } from './key';
import { hzToMidi, midiToHz, midiToName, pitchClassName } from './note';
import { clampShift, isInKey, keyLabel, shiftedKeyFor } from './music';

describe('key and shift math', () => {
  it('names keys with sharps by default', () => {
    expect(keyName({ tonic: 0, mode: 'major' })).toBe('C major');
    expect(keyName({ tonic: 9, mode: 'minor' })).toBe('A minor');
    expect(keyName({ tonic: 10, mode: 'minor' })).toBe('A# minor');
  });

  it('shifts keys up and down by semitones and wraps around the octave', () => {
    expect(keyName(shiftKey({ tonic: 9, mode: 'minor' }, 3))).toBe('C minor');
    expect(keyName(shiftKey({ tonic: 9, mode: 'minor' }, -3))).toBe('F# minor');
    expect(keyName(shiftKey({ tonic: 10, mode: 'minor' }, 3))).toBe('C# minor');
    expect(keyName(shiftKey({ tonic: 0, mode: 'major' }, -1))).toBe('B major');
    expect(keyName(shiftKey({ tonic: 11, mode: 'major' }, 4))).toBe('D# major');
  });

  it('keeps the mode unchanged when shifting', () => {
    expect(shiftKey({ tonic: 2, mode: 'major' }, 4).mode).toBe('major');
    expect(shiftKey({ tonic: 2, mode: 'minor' }, -4).mode).toBe('minor');
  });

  it('limits per-song shift to plus or minus four semitones', () => {
    expect(clampShift(0)).toBe(0);
    expect(clampShift(3)).toBe(3);
    expect(clampShift(9)).toBe(9);
    expect(clampShift(-9)).toBe(-9);
    expect(clampShift(100)).toBe(36);
    expect(clampShift(-100)).toBe(-36);
    expect(clampShift(Number.NaN)).toBe(0);
    expect(clampShift(1.6)).toBe(2);
  });

  it('shifts a song key for the per-song shift', () => {
    expect(shiftedKeyFor({ tonic: 9, mode: 'minor' }, 3)).toEqual({ tonic: 0, mode: 'minor' });
    expect(keyLabel(shiftedKeyFor({ tonic: 9, mode: 'minor' }, 3)!, 'sharp')).toBe('C minor');
    expect(shiftedKeyFor({ tonic: null, mode: null }, 2)).toBeNull();
  });

  it('respects flat accidentals when displaying labels', () => {
    expect(keyLabel({ tonic: 10, mode: 'minor' }, 'flat')).toBe('Bb minor');
    expect(keyLabel({ tonic: 3, mode: 'major' }, 'flat')).toBe('Eb major');
    expect(keyLabel({ tonic: 3, mode: 'major' }, 'sharp')).toBe('D# major');
  });

  it('checks in-key notes against a shifted key', () => {
    const cMinor = { tonic: 0, mode: 'minor' as const };
    expect(isInKey(60, cMinor)).toBe(true);
    expect(isInKey(63, cMinor)).toBe(true);
    expect(isInKey(64, cMinor)).toBe(false);
    expect(isInKey(69, { tonic: 9, mode: 'minor' })).toBe(true);
    expect(isInKey(68, { tonic: 9, mode: 'minor' })).toBe(false);
  });

  it('uses the copied note math', () => {
    expect(hzToMidi(440)).toBeCloseTo(69, 6);
    expect(midiToHz(69)).toBeCloseTo(440, 6);
    expect(midiToName(69)).toBe('A4');
    expect(pitchClassName(10)).toBe('A#');
  });
});

import { describe, expect, it } from 'vitest';
import { noteFrequency } from './note';

describe('noteFrequency', () => {
  it('maps octave and pitch class to Hz', () => {
    expect(noteFrequency(0, 4)).toBeCloseTo(261.63, 2);
    expect(noteFrequency(9, 4)).toBeCloseTo(440, 5);
    expect(noteFrequency(11, 2)).toBeCloseTo(123.47, 2);
    expect(noteFrequency(0, 6)).toBeCloseTo(1046.5, 1);
  });

  it('respects the set A4', () => {
    expect(noteFrequency(9, 4, 432)).toBeCloseTo(432, 5);
    expect(noteFrequency(0, 4, 432)).toBeCloseTo(256.87, 2);
  });
});

import { describe, expect, it } from 'vitest';
import { PLACEHOLDER_PEAKS } from './waveform';

describe('PLACEHOLDER_PEAKS', () => {
  it('is a flat row, so it cannot be mistaken for the song', () => {
    expect(new Set(PLACEHOLDER_PEAKS).size).toBe(1);
    expect(PLACEHOLDER_PEAKS.length).toBe(72);
  });
});

import { describe, expect, it } from 'vitest';
import { normalizeSong } from './data';
import { baseShift } from './music';

describe('baseShift', () => {
  it('is zero without a separate audio key', () => {
    expect(baseShift({ tonic: 2, audioTonic: null })).toBe(0);
    expect(baseShift({ tonic: 2 })).toBe(0);
    expect(baseShift({ tonic: null, audioTonic: 0 })).toBe(0);
  });
  it('takes the shortest way from the MP3 key to the performance key', () => {
    expect(baseShift({ tonic: 2, audioTonic: 0 })).toBe(2); // C to D
    expect(baseShift({ tonic: 0, audioTonic: 2 })).toBe(-2); // D to C
    expect(baseShift({ tonic: 1, audioTonic: 10 })).toBe(3); // A# to C#
    expect(baseShift({ tonic: 10, audioTonic: 1 })).toBe(-3);
    expect(baseShift({ tonic: 6, audioTonic: 0 })).toBe(6);
  });
});

describe('normalizeSong audioTonic', () => {
  const base = { id: 's', title: 'T', singers: [], tonic: 2, mode: 'major', instrumental: '', duration: 0 };
  it('keeps a different valid audio key', () => {
    expect(normalizeSong({ ...base, audioTonic: 0 })?.audioTonic).toBe(0);
  });
  it('drops it when equal, invalid, or there is no performance key', () => {
    expect(normalizeSong({ ...base, audioTonic: 2 })?.audioTonic).toBeNull();
    expect(normalizeSong({ ...base, audioTonic: 14 })?.audioTonic).toBeNull();
    expect(normalizeSong({ ...base, tonic: null, mode: null, audioTonic: 0 })?.audioTonic).toBeNull();
  });
});

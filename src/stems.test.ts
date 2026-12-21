import { describe, expect, it } from 'vitest';
import { encodeMp3 } from './mp3Encode';
import { looksLikeMp3 } from './data';
import { isEffectivelyMono, splitVocals, trimChannels } from './stems';

const RATE = 22050;

function sine(hz: number, seconds: number, amp: number): Float32Array {
  const out = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * hz * i) / RATE);
  return out;
}

function energy(samples: Float32Array, from = 0.5, to = 1.5): number {
  let sum = 0;
  const a = Math.round(from * RATE);
  const b = Math.round(to * RATE);
  for (let i = a; i < b; i++) sum += samples[i] * samples[i];
  return sum / (b - a);
}

describe('splitVocals', () => {
  it('moves a centred mid-range tone to the vocals and keeps a panned tone in the backing', () => {
    const centre = sine(880, 2, 0.4);
    const panned = sine(1500, 2, 0.4);
    const left = new Float32Array(centre.length);
    const right = new Float32Array(centre.length);
    for (let i = 0; i < left.length; i++) {
      left[i] = centre[i] + panned[i]; // 880 Hz in both ears, 1500 Hz only in the left ear
      right[i] = centre[i];
    }
    const result = splitVocals(left, right, RATE);
    const vocalEnergy = energy(result.vocals);
    // The centred tone's power is 0.4^2/2 = 0.08; most of it should be in the vocals.
    expect(vocalEnergy).toBeGreaterThan(0.04);
    // The panned tone must not leak into the vocals much.
    const sideOnly = sine(1500, 2, 0.4);
    expect(vocalEnergy).toBeLessThan(0.08 + energy(sideOnly) * 0.2);
    // The right backing lost the centred tone.
    expect(energy(result.backingRight)).toBeLessThan(0.03);
    // The left backing still holds the panned tone.
    expect(energy(result.backingLeft)).toBeGreaterThan(0.05);
  });

  it('keeps bass in the backing even when it is centred', () => {
    const bass = sine(60, 2, 0.5);
    const left = bass.slice();
    const right = bass.slice();
    const result = splitVocals(left, right, RATE);
    expect(energy(result.vocals)).toBeLessThan(0.005);
    expect(energy(result.backingLeft)).toBeGreaterThan(0.1);
  });
});

describe('isEffectivelyMono', () => {
  it('spots identical channels', () => {
    const a = sine(440, 1, 0.3);
    expect(isEffectivelyMono(a, a.slice())).toBe(true);
    expect(isEffectivelyMono(a, sine(660, 1, 0.3))).toBe(false);
  });
});

describe('trimChannels', () => {
  it('cuts the same span from every channel and keeps everything when the span covers it', () => {
    const a = sine(440, 2, 0.3);
    const [trimmed] = trimChannels([a], RATE, 0.5, 1.5);
    expect(trimmed.length).toBe(RATE);
    expect(trimChannels([a], RATE, 0, 0)[0]).toBe(a);
  });
});

describe('encodeMp3', () => {
  it('produces a valid mp3', () => {
    const a = sine(440, 1, 0.3);
    const bytes = encodeMp3([a, a], RATE, 128);
    expect(bytes.length).toBeGreaterThan(1000);
    expect(looksLikeMp3(bytes)).toBe(true);
  });
});

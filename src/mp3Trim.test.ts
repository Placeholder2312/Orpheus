import { describe, expect, it } from 'vitest';
import { parseCutSeconds, trimMp3 } from './mp3Trim';

// MPEG1 Layer III, 128 kbps, 44.1 kHz, no padding: 417-byte frames of 1152/44100 s.
function fakeMp3(frames: number, id3 = 0): Uint8Array {
  const out = new Uint8Array(id3 + frames * 417);
  if (id3) {
    out.set([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, id3 - 10], 0);
  }
  for (let i = 0; i < frames; i++) out.set([0xff, 0xfb, 0x90, 0x00], id3 + i * 417);
  return out;
}

describe('trimMp3', () => {
  const frameSeconds = 1152 / 44100;
  it('keeps whole frames up to the cut', () => {
    const result = trimMp3(fakeMp3(100), 1);
    expect(result).not.toBeNull();
    expect(result!.data.length).toBe(38 * 417);
    expect(result!.seconds).toBeCloseTo(38 * frameSeconds, 6);
    expect(result!.seconds).toBeLessThanOrEqual(1);
  });
  it('keeps an ID3 tag at the start', () => {
    const result = trimMp3(fakeMp3(100, 20), 1);
    expect(result!.data.length).toBe(20 + 38 * 417);
    expect(result!.data[0]).toBe(0x49);
  });
  it('leaves a file that is already short enough alone', () => {
    expect(trimMp3(fakeMp3(10), 60)).toBeNull();
  });
  it('ignores things that are not Layer III mp3', () => {
    expect(trimMp3(new Uint8Array(5000), 1)).toBeNull();
  });
});

describe('parseCutSeconds', () => {
  it('reads m:ss and minutes', () => {
    expect(parseCutSeconds('2:30')).toBe(150);
    expect(parseCutSeconds('2.5')).toBe(150);
    expect(parseCutSeconds('')).toBe(0);
    expect(parseCutSeconds('abc')).toBeNaN();
    expect(parseCutSeconds('1:75')).toBeNaN();
  });
});

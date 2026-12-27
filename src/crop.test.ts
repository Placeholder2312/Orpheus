import { describe, expect, it } from 'vitest';
import { clampCrop } from './crop';

describe('crop', () => {
  it('keeps at least a second and stays inside the song', () => {
    expect(clampCrop(-5, 500, 200)).toBeNull();
    expect(clampCrop(10, 10.2, 200)).toEqual({ start: 10, end: 11 });
    expect(clampCrop(199.5, 300, 200)).toEqual({ start: 199, end: 200 });
    expect(clampCrop(20, 150, 200)).toEqual({ start: 20, end: 150 });
  });
});

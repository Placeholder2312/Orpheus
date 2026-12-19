import { describe, expect, it } from 'vitest';
import { MAX_MP3_BYTES, parseSet } from './data';

describe('storage configuration', () => {
  it('caps MP3 uploads at 20 MB, below the 25 MiB Workers KV value limit', () => {
    expect(MAX_MP3_BYTES).toBe(20 * 1024 * 1024);
    expect(MAX_MP3_BYTES).toBeLessThan(25 * 1024 * 1024);
  });

  it('parses a stored set safely', () => {
    expect(parseSet(null)).toEqual({ version: 0, accidentals: 'sharp', songs: [] });
    const set = parseSet({
      version: 3,
      accidentals: 'flat',
      songs: [
        {
          id: 'song-1',
          title: 'Test',
          singers: ['Alex'],
          tonic: 9,
          mode: 'minor',
          instrumental: 'audio/test-12345678.mp3',
          duration: 12.5,
        },
      ],
    });
    expect(set.version).toBe(3);
    expect(set.accidentals).toBe('flat');
    expect(set.songs).toHaveLength(1);
    expect(set.songs[0].instrumental).toBe('audio/test-12345678.mp3');
  });
});

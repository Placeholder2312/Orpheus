import { describe, expect, it } from 'vitest';
import { PART_LABEL, PART_ORDER, partKey, partsOf } from './parts';

describe('song parts', () => {
  it('orders parts Vocals, Guitar, Track', () => {
    expect(PART_ORDER).toEqual(['vocals', 'guitar', 'track']);
    expect(PART_ORDER.map((kind) => PART_LABEL[kind])).toEqual(['Vocals', 'Guitar', 'Track']);
  });

  it('reads each part from the right song field', () => {
    const song = { instrumental: 't.mp3', vocals: 'v.mp3', guitar: 'g.mp3' };
    expect(partKey(song, 'track')).toBe('t.mp3');
    expect(partKey(song, 'vocals')).toBe('v.mp3');
    expect(partKey(song, 'guitar')).toBe('g.mp3');
  });

  it('lists only the parts a song has, in display order', () => {
    expect(partsOf({ instrumental: 't.mp3', vocals: 'v.mp3', guitar: 'g.mp3' })).toEqual([
      'vocals',
      'guitar',
      'track',
    ]);
    expect(partsOf({ instrumental: 't.mp3', guitar: 'g.mp3' })).toEqual(['guitar', 'track']);
    expect(partsOf({ instrumental: 't.mp3', vocals: '' })).toEqual(['track']);
    expect(partsOf({ instrumental: '' })).toEqual([]);
  });
});

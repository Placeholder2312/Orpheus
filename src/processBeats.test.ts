import { describe, expect, it } from 'vitest';
import { beatKey, processSummary, songsWithoutBeats } from './processBeats';
import type { OrpheusSet, Song } from './types';

const song = (id: string, more: Partial<Song> = {}) => ({ id, title: id, vocals: `${id}-v`, guitar: `${id}-g`, instrumental: '', ...more }) as Song;

describe('process songs', () => {
  it('takes every song with audio and no saved beat, later and community ones too', () => {
    const set = {
      songs: [song('a'), song('b'), song('empty', { vocals: '', guitar: '' })],
      later: [song('c')],
      community: [song('d')],
      analysis: { b: { grid: { bpm: 90, start: 0 } }, c: { heard: { seconds: 1, heard: [] } } },
    } as unknown as OrpheusSet;
    expect(songsWithoutBeats(set).map((s) => s.id)).toEqual(['a', 'd', 'c']);
  });
  it('listens to the same recording as the song page', () => {
    expect(beatKey(song('a', { instrumental: 'full' }))).toBe('full');
    expect(beatKey(song('a'))).toBe('a-g');
    expect(beatKey(song('a', { guitar: '' }))).toBe('a-v');
  });
  it('says what happened', () => {
    expect(processSummary({ saved: { a: { bpm: 1, start: 0 } }, unclear: ['B'], unread: [], stopped: null })).toBe('Saved beats for 1 song. No clear beat in B.');
  });
});

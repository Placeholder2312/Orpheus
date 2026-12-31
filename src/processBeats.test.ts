import { describe, expect, it } from 'vitest';
import { medleyAudioSignature } from './audioSignature';
import { beatItems, beatKey, mashupsWithoutBeats, processBeats, processSummary, songsWithoutBeats } from './processBeats';
import type { OrpheusSet, Song } from './types';

const song = (id: string, more: Partial<Song> = {}) => ({ id, title: id, vocals: `${id}-v`, guitar: `${id}-g`, instrumental: '', ...more }) as Song;

describe('process songs', () => {
  it('takes every song with audio and no saved beat, later and community ones too', () => {
    const set = {
      songs: [song('a'), song('b'), song('empty', { vocals: '', guitar: '' })],
      later: [song('c')],
      community: [song('d')],
      analysis: { b: { grid: { bpm: 90, start: 0, model: 2 } }, c: { heard: { seconds: 1, heard: [] } } },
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
  it('does nothing, and loads no model, when there are no beat items', async () => {
    const statuses: string[] = [];
    const result = await processBeats([], new AbortController().signal, (text) => statuses.push(text));
    expect(result).toEqual({ saved: {}, unclear: [], unread: [], stopped: null });
    expect(statuses).toEqual([]);
  });
});

describe('older beats', () => {
  it('redoes a beat from an older model, but never one a person corrected by hand', () => {
    const set = {
      songs: [song('a'), song('b'), song('c')],
      later: [],
      community: [],
      analysis: { a: { grid: { bpm: 90, start: 0 } }, b: { grid: { bpm: 90, start: 0, by: 'hand' } }, c: { grid: { bpm: 90, start: 0, model: 2 } } },
    } as unknown as OrpheusSet;
    expect(songsWithoutBeats(set).map((s) => s.id)).toEqual(['a']);
  });
});

describe('Mashup beats', () => {
  const linked = [song('a', { transition: true }), song('b')];
  const medleys = { 'a+b': { audio: { track: 'joined', duration: 300, marks: [{ start: 150, next: 160 }] } } };
  it('asks for the joined recording of a Mashup that has one and no saved beat', () => {
    const set = { songs: linked, later: [], community: [], medleys } as unknown as OrpheusSet;
    expect(mashupsWithoutBeats(set)).toEqual([{ id: 'a+b', title: 'a + b', key: 'joined', signature: medleyAudioSignature({ track: 'joined', duration: 300 }) }]);
    expect(beatItems(set).map((item) => item.id)).toEqual(['a', 'b', 'a+b']);
  });
  it('skips a Mashup that already has its beat or no joined recording', () => {
    const done = { songs: linked, later: [], community: [], medleys, analysis: { 'a+b': { grid: { bpm: 90, start: 0, model: 2 } } } } as unknown as OrpheusSet;
    expect(mashupsWithoutBeats(done)).toEqual([]);
    expect(mashupsWithoutBeats({ songs: linked, later: [], community: [] } as unknown as OrpheusSet)).toEqual([]);
  });
});

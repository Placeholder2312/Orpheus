import { describe, expect, it } from 'vitest';
import { fromBlocks, insertSong, linkBlocks, lostRecordings, moveBlock, removeSong, separateSong, setBreak, toBlocks } from './setBlocks';
import type { Medley, Song } from './types';

const song = (id: string, more: Partial<Song> = {}): Song => ({ id, title: id, singers: [], tonic: null, mode: null, audioTonic: null, instrumental: '', vocals: `${id}-v`, guitar: '', duration: 100, lyrics: `words of ${id}`, transition: false, ...more });

/** "A B+C| D": + links, | is a Break after. */
const list = (text: string): Song[] =>
  text.split(' ').flatMap((block) => {
    const rest = block.replace('|', '').split('+');
    return rest.map((id, i) => song(id, { transition: i < rest.length - 1, ...(block.endsWith('|') && i === rest.length - 1 ? { breakAfter: true } : {}) }));
  });
const show = (songs: readonly Song[]): string => songs.map((s, i) => `${s.id}${s.breakAfter ? '|' : ''}${s.transition ? '+' : i < songs.length - 1 ? ' ' : ''}`).join('');

describe('blocks', () => {
  it('survive the round trip with every field and link', () => {
    const songs = [song('a', { breakAfter: true, breakLabel: 'Interval' }), song('b', { transition: true, addedBy: 'Sam' }), song('c', { startPc: 3 })];
    expect(toBlocks(songs).map((block) => block.songs.map((s) => s.id))).toEqual([['a'], ['b', 'c']]);
    expect(fromBlocks(toBlocks(songs))).toEqual(songs);
  });
  it('drops a link from the last song, which links to nothing', () => {
    expect(show(fromBlocks(toBlocks([song('a'), song('b', { transition: true })])))).toBe('a b');
  });
  it('move a song across a Mashup without joining it', () => {
    expect(show(moveBlock(list('a b+c d'), 0, 2))).toBe('b+c a d');
    expect(show(moveBlock(list('a b+c d'), 2, 1))).toBe('a d b+c');
  });
  it('move a whole Mashup, in order, while a Break stays in its place', () => {
    expect(show(moveBlock(list('a b+c| d'), 1, 3))).toBe('a d| b+c');
    expect(show(moveBlock(list('a| b c'), 0, 3))).toBe('b| c a');
    expect(show(moveBlock(list('a b'), 0, 1))).toBe('a b');
  });
});

describe('inserting', () => {
  it('goes at the start, between songs, and around a Mashup', () => {
    expect(show(insertSong(list('a b'), song('x'), null))).toBe('x a b');
    expect(show(insertSong(list('a b'), song('x'), 'a'))).toBe('a x b');
    expect(show(insertSong(list('a b+c d'), song('x'), 'a'))).toBe('a x b+c d');
    // anchored on any member, it goes after the whole Mashup, never inside
    expect(show(insertSong(list('a b+c d'), song('x'), 'b'))).toBe('a b+c x d');
    expect(show(insertSong(list('a| b'), song('x'), 'a'))).toBe('a| x b');
  });
  it('adds a Mashup member at the end, taking the Break with it', () => {
    expect(show(insertSong(list('a+b| c'), song('x'), 'a', true))).toBe('a+b+x| c');
  });
  it('keeps a song linked to what follows when it says so, and falls back to the end', () => {
    expect(show(insertSong(list('a b'), song('x', { transition: true }), 'a'))).toBe('a x+b');
    expect(show(insertSong(list('a b'), song('x'), 'gone'))).toBe('a b x');
  });
  it('lands the new song where it was asked and every Break stays with the song it follows', () => {
    expect(show(insertSong(list('a| b c'), song('x'), null))).toBe('x a| b c');
    expect(show(insertSong(list('a b+c| d'), song('x'), 'a'))).toBe('a x b+c| d');
    expect(show(insertSong(list('a b+c| d'), song('x'), 'c'))).toBe('a b+c| x d');
  });
});

describe('Mashup changes', () => {
  it('deleting a middle member leaves the others linked', () => {
    expect(show(removeSong(list('a+b+c d'), 'b'))).toBe('a+c d');
  });
  it('deleting the last member does not link what remains to the next block', () => {
    expect(show(removeSong(list('a+b c'), 'b'))).toBe('a c');
  });
  it('keeps the interval in the show when its block goes', () => {
    expect(show(removeSong(list('a b| c'), 'b'))).toBe('a| c');
    expect(show(removeSong(list('a+b| c'), 'b'))).toBe('a| c');
  });
  it('separating a member splits the Mashup there', () => {
    expect(show(separateSong(list('a+b+c+d| e'), 'b'))).toBe('a b c+d| e');
    expect(show(separateSong(list('a+b+c'), 'c'))).toBe('a+b c');
  });
  it('links two blocks, keeping the lower Break', () => {
    expect(show(linkBlocks(list('a| b+c| d'), 0))).toBe('a+b+c| d');
  });
  it('adds, names and removes a Break after a whole Mashup', () => {
    const named = setBreak(list('a+b c'), 0, true, ' Interval ');
    expect([show(named), named[1].breakLabel]).toEqual(['a+b| c', 'Interval']);
    expect(show(setBreak(named, 0, false))).toBe('a+b c');
  });
});

describe('joined recordings', () => {
  const medleys: Record<string, Medley> = { 'b+c': { audio: { vocals: 'audio/x.mp3', duration: 200, marks: [{ start: 90, next: 100 }] } } };
  const songs = list('a b+c d');
  it('are not lost by moving the intact Mashup', () => {
    expect(lostRecordings(songs, moveBlock(songs, 1, 3), medleys)).toEqual([]);
  });
  it('are reported when the members change', () => {
    for (const next of [separateSong(songs, 'b'), removeSong(songs, 'c'), linkBlocks(songs, 1), insertSong(songs, song('x'), 'b', true)]) expect(lostRecordings(songs, next, medleys)).toEqual([['b', 'c']]);
  });
});

describe('a Break after the last block', () => {
  const plain = (id: string, transition = false) => ({ id, transition }) as never as Parameters<typeof setBreak>[0][number];
  it('goes on the last song, or the whole last Mashup, and stays last when blocks move', () => {
    const songs = setBreak([plain('a'), plain('b', true), plain('c')], 1, true, 'End');
    expect([songs[2].breakAfter, songs[2].breakLabel]).toEqual([true, 'End']);
    expect(moveBlock(songs, 1, 0).map((song) => [song.id, !!song.breakAfter])).toEqual([['b', false], ['c', false], ['a', true]]);
    expect(setBreak(songs, 1, false).some((song) => song.breakAfter)).toBe(false);
  });
});

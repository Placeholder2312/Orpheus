import { describe, expect, it } from 'vitest';
import { chainFor, joinedAudio, joinedLengths, keyPlan, memoryLevel, sectionAt, sharedParts } from './medley';
import type { Song } from './types';

const song = (id: string, transition = false, extra: Partial<Song> = {}): Song => ({
  id, title: id, singers: [], tonic: null, mode: null, instrumental: '', vocals: `audio/${id}.mp3`, duration: 100, lyrics: '', transition, ...extra,
});

describe('medley', () => {
  const songs = [song('a'), song('b', true), song('c', true, { instrumental: 'audio/t.mp3' }), song('d'), song('e', true)];

  it('finds the whole chain from any of its songs', () => {
    for (const id of ['b', 'c', 'd']) expect(chainFor(songs, id)?.map((s) => s.id)).toEqual(['b', 'c', 'd']);
    expect(chainFor(songs, 'a')).toBeNull();
    expect(chainFor(songs, 'e')).toBeNull(); // linked to nothing after it
  });

  it('opens normally when a linked song has no audio', () => {
    expect(chainFor([song('a', true), song('b', false, { vocals: '' })], 'a')).toBeNull();
  });

  it('only offers recordings that every song has', () => {
    expect(sharedParts(chainFor(songs, 'b')!)).toEqual(['vocals']);
  });

  it('rejects joined audio whose marks do not fit', () => {
    const chain = [song('a', true), song('b')];
    const base = { vocals: 'audio/j.mp3', duration: 200 };
    const medley = (marks: { start: number; next: number }[]) => ({ audio: { ...base, marks } });
    expect(joinedAudio(medley([{ start: 90, next: 100 }]), chain)).not.toBeNull();
    expect(joinedAudio(medley([]), chain)).toBeNull();
    expect(joinedAudio(medley([{ start: 100, next: 90 }]), chain)).toBeNull();
    expect(joinedAudio(medley([{ start: 90, next: 250 }]), chain)).toBeNull();
  });

  it('knows which section is playing', () => {
    const marks = [{ start: 90, next: 100 }];
    expect(sectionAt(marks, 10)).toEqual({ song: 0, inChange: false });
    expect(sectionAt(marks, 95)).toEqual({ song: 0, inChange: true });
    expect(sectionAt(marks, 100)).toEqual({ song: 1, inChange: false });
  });

  it('loads less on small phones, long medleys and after a failure', () => {
    expect(memoryLevel({ seconds: 400, recordings: 2, deviceMemory: 8, failures: 0 })).toBe(0);
    expect(memoryLevel({ seconds: 400, recordings: 2, deviceMemory: 2, failures: 0 })).toBe(1);
    expect(memoryLevel({ seconds: 900, recordings: 3, failures: 0 })).toBe(1);
    expect(memoryLevel({ seconds: 400, recordings: 1, failures: 1 })).toBe(1);
    expect(memoryLevel({ seconds: 400, recordings: 1, failures: 2 })).toBe(2);
  });

  it('adds a change to one song on top of its recording offset', () => {
    expect(keyPlan([{ start: 90, next: 100 }], [0, 2], [-1, 0])).toEqual([{ at: 0, shift: -1 }, { at: 100, shift: 2 }]);
  });
});

describe('joinedLengths', () => {
  const song = (id: string, transition: boolean): Song => ({ id, title: id, transition, vocals: `${id}.mp3`, duration: 100 }) as unknown as Song;
  it('splits the joined recording at each part start so the parts add up to it', () => {
    const songs = [song('a', true), song('b', false), song('c', false)];
    const medleys = { 'a+b': { audio: { vocals: 'x.mp3', duration: 300, marks: [{ start: 150, next: 160 }] } } };
    const lengths = joinedLengths(songs, medleys);
    expect(lengths.get('a')).toBe(160);
    expect(lengths.get('b')).toBe(140);
    expect(lengths.has('c')).toBe(false);
  });
  it('leaves a Mashup without a joined recording to its songs', () => {
    expect(joinedLengths([song('a', true), song('b', false)], {}).size).toBe(0);
  });
});

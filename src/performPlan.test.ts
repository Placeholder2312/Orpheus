import { describe, expect, it } from 'vitest';
import { buildPerformPlan, MAX_BREAK, cleanBreak, stepBreak } from './performPlan';
import { medleyId } from './medley';
import type { Medley, OrpheusSet, Song } from './types';

const song = (id: string, transition = false, extra: Partial<Song> = {}): Song => ({
  id, title: id, singers: [], tonic: null, mode: null, instrumental: '', vocals: `audio/${id}.mp3`, duration: 100, lyrics: '', transition, ...extra,
});

const set = (songs: Song[], medleys: Record<string, Medley> = {}): OrpheusSet => ({
  version: 0, accidentals: 'sharp', a4: 440, songs, medleys,
});

const joined = (duration = 200, marks = [{ start: 90, next: 100 }], extra: Partial<NonNullable<Medley['audio']>> = {}): NonNullable<Medley['audio']> => ({
  vocals: 'audio/join-v.mp3', track: 'audio/join-t.mp3', duration, marks, ...extra,
});

describe('buildPerformPlan', () => {
  it('folds a linked chain with a joined recording into one item', () => {
    const a = song('a', true, { title: 'First', tonic: 0, mode: 'major', lyrics: 'one', breakAfter: true });
    const b = song('b', false, { title: 'Second', tonic: 2, mode: 'minor', lyrics: 'two', breakAfter: true, breakLabel: 'Interval' });
    const plan = buildPerformPlan(set([a, b], { [medleyId([a, b])]: { audio: joined() } }));
    expect(plan.items).toHaveLength(1);
    const item = plan.items[0];
    expect(item.song.id).toBe('a+b');
    expect(item.song.title).toBe('First → Second');
    expect(item.song.duration).toBe(200);
    expect(item.song.vocals).toBe('audio/join-v.mp3');
    expect(item.song.instrumental).toBe('audio/join-t.mp3');
    expect(item.song.guitar).toBe('');
    expect(item.song.lyrics).toBe('one\n\ntwo');
    expect(item.song.transition).toBe(false);
    expect(item.song.breakAfter).toBe(true);
    expect(item.song.breakLabel).toBe('Interval');
    expect(item.joined).toEqual(joined());
    expect(item.marks).toEqual([{ start: 90, next: 100 }]);
    expect(item.chain.map((song) => song.id)).toEqual(['a', 'b']);
    expect(plan.groups.get('a+b')).toBe(item);
  });

  it('leaves linked songs separate when there is no joined recording', () => {
    const a = song('a', true);
    const b = song('b');
    const plan = buildPerformPlan(set([a, b]));
    expect(plan.items.map((item) => item.song.id)).toEqual(['a', 'b']);
    expect(plan.groups.size).toBe(0);
    expect(plan.items.every((item) => item.joined === null)).toBe(true);
  });

  it('leaves linked songs separate when the joined recording does not fit the chain', () => {
    const a = song('a', true);
    const b = song('b');
    const plan = buildPerformPlan(set([a, b], { [medleyId([a, b])]: { audio: joined(200, []) } }));
    expect(plan.items.map((item) => item.song.id)).toEqual(['a', 'b']);
    expect(plan.groups.size).toBe(0);
  });

  it('does not join chains longer than the limit', () => {
    const songs = Array.from({ length: 5 }, (_, i) => song(`s${i}`, i < 4));
    const plan = buildPerformPlan(set(songs, { [medleyId(songs)]: { audio: joined(500, [90, 190, 290, 390].map((n) => ({ start: n, next: n + 10 }))) } }));
    expect(plan.items.map((item) => item.song.id)).toEqual(['s0', 's1', 's2', 's3', 's4']);
    expect(plan.groups.size).toBe(0);
  });

  it('skips songs without audio but keeps other items in order', () => {
    const a = song('a', false, { vocals: '', instrumental: '' });
    const b = song('b');
    const plan = buildPerformPlan(set([a, b]));
    expect(plan.items.map((item) => item.song.id)).toEqual(['b']);
  });
});

describe('break length', () => {
  it('steps by half minutes, then by minutes, and stays in range', () => {
    expect(stepBreak(0, 1)).toBe(30);
    expect(stepBreak(30, -1)).toBe(0);
    expect(stepBreak(0, -1)).toBe(0);
    expect(stepBreak(300, 1)).toBe(360);
    expect(stepBreak(360, -1)).toBe(300);
    expect(stepBreak(300, -1)).toBe(270);
    expect(stepBreak(MAX_BREAK, 1)).toBe(MAX_BREAK);
    expect(cleanBreak('x')).toBe(0);
  });
});

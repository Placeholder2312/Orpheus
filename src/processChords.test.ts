import { describe, expect, it } from 'vitest';
import type { AnalysisHeard } from './analysisSchema';
import { songAudioSignature } from './audioSignature';
import { LV_MODEL, LV_PROCESSING_VERSION, type LvAnalyzeOutcome } from './lvChordia';
import type { LvSession } from './lvChordiaRun';
import { createAudioCache } from './processAudio';
import { chordItems, chordSummary, harmonyKeys, hasCurrentDeepHeard, processChords, songsWithoutDeepChords, type ChordItem } from './processChords';
import type { OrpheusSet, Song } from './types';

const song = (id: string, more: Partial<Song> = {}) =>
  ({ id, title: id, vocals: `${id}-v`, guitar: '', instrumental: '', ...more }) as Song;
const sig = (id: string, more: Partial<Song> = {}) => songAudioSignature(song(id, more));
const deep = (id: string, more: Partial<AnalysisHeard> = {}): AnalysisHeard => ({
  seconds: 10,
  heard: [[0, 'C']],
  source: 'lv-chordia',
  model: LV_MODEL,
  processingVersion: LV_PROCESSING_VERSION,
  audioSignature: sig(id),
  complete: true,
  ...more,
});
const fakeAudio = () =>
  createAudioCache(async (key) => ({ duration: 12, key } as unknown as AudioBuffer));
const item = (id: string, more: Partial<ChordItem> = {}): ChordItem => ({
  id,
  title: id.toUpperCase(),
  keys: [`${id}-v`],
  signature: sig(id),
  ...more,
});
const sessionOf = (analyze: LvSession['analyze']) => {
  let disposed = 0;
  return {
    session: { analyze, dispose: () => void disposed++ } as LvSession,
    disposed: () => disposed,
  };
};

describe('deep chord worklist', () => {
  it('takes individual songs with audio and no manual sheet, even with a fast result', () => {
    const set = {
      songs: [
        song('a'),
        song('b'),
        song('c'),
        song('d'),
        song('empty', { vocals: '' }),
        song('fast'),
        song('old'),
        song('partial'),
      ],
      community: [song('e')],
      later: [song('f')],
      chords: { b: { text: '| C . . . |', tonic: 0 }, blank: { text: '   ', tonic: null } },
      analysis: {
        c: { heard: deep('c') },
        fast: { heard: deep('fast', { source: 'rubato', model: 'v13' }) },
        old: { heard: deep('old', { processingVersion: 'old-version' }) },
        partial: { heard: deep('partial', { complete: false }) },
      },
    } as unknown as OrpheusSet;
    expect(songsWithoutDeepChords(set, () => null).map((i) => i.id)).toEqual(['a', 'd', 'fast', 'old', 'partial', 'e', 'f']);
    expect(songsWithoutDeepChords(set, () => null).find((i) => i.id === 'a')).toEqual({
      id: 'a',
      title: 'a',
      keys: ['a-v'],
      signature: sig('a'),
    });
  });
  it('only skips a current complete deep result for the exact audio, local or shared', () => {
    const current = deep('a');
    expect(hasCurrentDeepHeard(current, sig('a'))).toBe(true);
    expect(hasCurrentDeepHeard(current, sig('a', { vocals: 'new-audio' }))).toBe(false);
    expect(hasCurrentDeepHeard({ ...current, processingVersion: 'older' }, sig('a'))).toBe(false);
    expect(hasCurrentDeepHeard({ ...current, complete: false }, sig('a'))).toBe(false);
    expect(hasCurrentDeepHeard({ ...current, source: 'rubato' }, sig('a'))).toBe(false);
    expect(hasCurrentDeepHeard({ ...current, audioSignature: undefined }, sig('a'))).toBe(false);

    const set = { songs: [song('a'), song('local')], analysis: { a: { heard: current } } } as unknown as OrpheusSet;
    const local = (id: string) => (id === 'local' ? deep('local') : null);
    expect(songsWithoutDeepChords(set, local).map((i) => i.id)).toEqual([]);
  });
  it('uses only each Mashup member source audio, never the joined recording', () => {
    const set = {
      songs: [song('a', { transition: true, guitar: 'a-g', instrumental: 'a-t' }), song('b', { guitar: 'b-g' })],
      medleys: { 'a+b': { audio: { track: 'joined', duration: 300, marks: [] } } },
    } as unknown as OrpheusSet;
    const items = chordItems(set, () => null);
    expect(items.map((i) => i.id)).toEqual(['a', 'b']);
    expect(items[0].keys).toEqual(['a-t', 'a-g']);
    expect(items[1].keys).toEqual(['b-g']);
    expect(JSON.stringify(items)).not.toContain('joined');
  });
  it('follows the harmony mix policy', () => {
    expect(harmonyKeys(song('a', { instrumental: 't', guitar: 'g', vocals: 'v' }))).toEqual(['t', 'g']);
    expect(harmonyKeys(song('a', { guitar: 'g', vocals: 'v' }))).toEqual(['g']);
    expect(harmonyKeys(song('a', { instrumental: 't', vocals: 'v' }))).toEqual(['t']);
    expect(harmonyKeys(song('a', { vocals: 'v' }))).toEqual(['v']);
    expect(harmonyKeys(song('a', { vocals: '' }))).toEqual([]);
  });
});

describe('deep chord runner', () => {
  it('saves a complete high-priority result with its signature and processing version', async () => {
    const saved: [string, AnalysisHeard][] = [];
    const local: [string, AnalysisHeard][] = [];
    const { session, disposed } = sessionOf(async () => ({ status: 'done', heard: [[0, 'C'], [2, 'G']], seconds: 12.5, tuning: 0 }));
    const result = await processChords([item('a')], new AbortController().signal, () => undefined, () => undefined, {
      audio: fakeAudio(),
      openSession: () => session,
      save: async (id, heard) => (saved.push([id, heard]), true),
      writeLocal: (id, heard) => void local.push([id, heard]),
    });
    expect(result).toEqual({
      saved: {
        a: {
          seconds: 12.5,
          heard: [[0, 'C'], [2, 'G']],
          source: 'lv-chordia',
          model: LV_MODEL,
          processingVersion: LV_PROCESSING_VERSION,
          audioSignature: sig('a'),
          complete: true,
        },
      },
      failed: [],
      stopped: null,
    });
    expect(saved.map(([id]) => id)).toEqual(['a']);
    expect(local.map(([id]) => id)).toEqual(['a']);
    expect(disposed()).toBe(1);
  });
  it('continues after a per-song failure and stops on a fatal model failure', async () => {
    const first = sessionOf(async (_buffers, options) => {
      void options;
      return { status: 'error', message: 'Could not hear the chords.', fatal: false };
    });
    const savedA = await processChords([item('a'), item('b')], new AbortController().signal, () => undefined, () => undefined, {
      audio: fakeAudio(),
      openSession: () => first.session,
      save: async () => true,
      writeLocal: () => undefined,
    });
    expect(savedA.saved).toEqual({});
    expect(savedA.failed).toEqual(['A', 'B']);
    expect(savedA.stopped).toBeNull();
    expect(first.disposed()).toBe(1);

    let calls = 0;
    const fatal = sessionOf(async () => {
      calls++;
      return { status: 'error', message: 'The chord model could not start.', fatal: true };
    });
    const savedB = await processChords([item('a'), item('b')], new AbortController().signal, () => undefined, () => undefined, {
      audio: fakeAudio(),
      openSession: () => fatal.session,
      save: async () => true,
      writeLocal: () => undefined,
    });
    expect(calls).toBe(1);
    expect(savedB).toMatchObject({ saved: {}, failed: [], stopped: 'model', reason: 'The chord model could not start.' });
    expect(fatal.disposed()).toBe(1);
  });
  it('stops saving and reports a save failure', async () => {
    const local: string[] = [];
    const analyzed: string[] = [];
    const { session } = sessionOf(async (buffers) => {
      analyzed.push((buffers[0] as unknown as { key: string }).key);
      return { status: 'done', heard: [[0, 'C']], seconds: 12, tuning: 0 };
    });
    const result = await processChords([item('a'), item('b')], new AbortController().signal, () => undefined, () => undefined, {
      audio: fakeAudio(),
      openSession: () => session,
      save: async () => false,
      writeLocal: (id) => void local.push(id),
    });
    expect(result.saved).toEqual({});
    expect(result.stopped).toBe('save');
    expect(analyzed).toEqual(['a-v']);
    expect(local).toEqual(['a']);
  });
  it('discards a late result that arrives after Stop', async () => {
    const controller = new AbortController();
    let release: (outcome: LvAnalyzeOutcome) => void = () => undefined;
    let started: () => void = () => undefined;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { session } = sessionOf(
      () =>
        new Promise<LvAnalyzeOutcome>((resolve) => {
          release = resolve;
          started();
        }),
    );
    let saves = 0;
    let writes = 0;
    const pending = processChords([item('a')], controller.signal, () => undefined, () => undefined, {
      audio: fakeAudio(),
      openSession: () => session,
      save: async () => (saves++, true),
      writeLocal: () => void writes++,
    });
    await running;
    controller.abort();
    release({ status: 'done', heard: [[0, 'C']], seconds: 12, tuning: 0 });
    const result = await pending;
    expect(result).toEqual({ saved: {}, failed: [], stopped: 'cancelled' });
    expect(saves).toBe(0);
    expect(writes).toBe(0);
  });
  it('says what happened in plain words', () => {
    expect(chordSummary({ saved: {}, failed: [], stopped: null })).toBe('Saved chords for 0 songs.');
    expect(
      chordSummary({
        saved: { a: deep('a') },
        failed: ['B'],
        stopped: 'model',
        reason: 'The chord model could not start.',
      }),
    ).toBe('Saved chords for 1 song. Could not hear B. The chord model could not start.');
    expect(chordSummary({ saved: {}, failed: [], stopped: 'cancelled' })).toBe('Saved chords for 0 songs. Stopped.');
  });
});

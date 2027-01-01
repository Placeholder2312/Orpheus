import { describe, expect, it } from 'vitest';
import {
  analysisKey,
  cleanAnalysisEntry,
  heardMatchesAudio,
  gridMatchesAudio,
  mergeAnalysisEntry,
  mergeGrid,
  mergeHeard,
  parseAnalysisKey,
  type AnalysisGrid,
  type AnalysisHeard,
} from './analysisSchema';
import { analysisAudioFor, medleyAudioSignature, songAudioSignature } from './audioSignature';
import type { OrpheusSet, Song } from './types';

const grid = (more: Partial<AnalysisGrid> = {}): AnalysisGrid => ({ bpm: 100, start: 0, ...more });
const heard = (more: Partial<AnalysisHeard> = {}): AnalysisHeard => ({ seconds: 100, heard: [[0, 'C']], audioSignature: 'sig-a', complete: true, ...more });

describe('analysis priorities', () => {
  it('keeps hand grids over every automatic result, and newer automatic models over older ones', () => {
    const hand = grid({ by: 'hand', audioSignature: 'sig-a' });
    expect(mergeGrid(hand, grid({ model: 2, audioSignature: 'sig-a' }))).toBe(hand);
    const accurate = grid({ model: 2, audioSignature: 'sig-a' });
    expect(mergeGrid(accurate, grid({ audioSignature: 'sig-a' }))).toBe(accurate);
    expect(mergeGrid(grid({ audioSignature: 'sig-a' }), accurate)).toBe(accurate);
  });
  it('does not let a fast or legacy chord pass overwrite a deep one for the same audio', () => {
    const deep = heard({ source: 'lv-chordia', model: 'lv1' });
    const fast = heard({ source: 'rubato', model: 'v13' });
    const legacy = heard({ source: 'btc' });
    expect(mergeHeard(deep, fast)).toBe(deep);
    expect(mergeHeard(deep, legacy)).toBe(deep);
    expect(mergeHeard(fast, deep)).toBe(deep);
  });
  it('accepts a new audio signature even from a lower source, and rejects a partial rerun over a finished one', () => {
    const oldDeep = heard({ source: 'lv-chordia', audioSignature: 'sig-old' });
    const newFast = heard({ source: 'rubato', audioSignature: 'sig-new' });
    expect(mergeHeard(oldDeep, newFast)).toBe(newFast);
    const finished = heard({ source: 'rubato', complete: true });
    const partial = heard({ source: 'rubato', complete: false });
    expect(mergeHeard(finished, partial)).toBe(finished);
    expect(mergeHeard(partial, finished)).toBe(finished);
  });
  it('merges fields independently and refuses stale audio without touching the other field', () => {
    const current = { grid: grid({ model: 2, audioSignature: 'sig-a' }), heard: heard({ source: 'rubato' }) };
    const merged = mergeAnalysisEntry(current, { grid: grid({ by: 'hand', audioSignature: 'sig-a' }) });
    expect(merged.grid?.by).toBe('hand');
    expect(merged.heard).toEqual(current.heard);
  });
  it('matches legacy results with no signature and treats hand grids as always valid', () => {
    expect(gridMatchesAudio(grid({ model: 2 }), 'sig-a')).toBe(true);
    expect(gridMatchesAudio(grid({ by: 'hand', audioSignature: 'old' }), 'sig-a')).toBe(true);
    expect(gridMatchesAudio(grid({ audioSignature: 'old' }), 'sig-a')).toBe(false);
    expect(heardMatchesAudio(heard({ audioSignature: 'old' }), 'sig-a')).toBe(false);
  });
});

describe('cleaning and keys', () => {
  it('keeps provenance, signature, completeness and long chord names, and drops bad data', () => {
    const clean = cleanAnalysisEntry({
      grid: { bpm: 90, start: 1, model: 2, by: 'hand', audioSignature: 'sig', junk: 1 },
      heard: { seconds: 10, heard: [[0, 'C#maj7#11']], source: 'lv-chordia', model: 'm', audioSignature: 'sig', complete: false, junk: 1 },
    });
    expect(clean).toEqual({
      grid: { bpm: 90, start: 1, model: 2, by: 'hand', audioSignature: 'sig' },
      heard: { seconds: 10, heard: [[0, 'C#maj7#11']], source: 'lv-chordia', model: 'm', audioSignature: 'sig', complete: false },
    });
    expect(cleanAnalysisEntry({ grid: { bpm: 90, start: 1, bars: 'nope' } })).toEqual({});
    expect(cleanAnalysisEntry({ heard: { seconds: 10, heard: [[0, 'C'.repeat(33)]] } })).toEqual({});
  });
  it('keeps a valid processing version and drops empty or oversized ones', () => {
    const base = { seconds: 10, heard: [[0, 'C']] };
    expect(cleanAnalysisEntry({ heard: { ...base, processingVersion: 'v1' } }).heard?.processingVersion).toBe('v1');
    expect(cleanAnalysisEntry({ heard: { ...base, processingVersion: '' } }).heard?.processingVersion).toBeUndefined();
    expect(cleanAnalysisEntry({ heard: { ...base, processingVersion: 'x'.repeat(65) } }).heard?.processingVersion).toBeUndefined();
  });
  it('uses separate keys per song and field, even for Mashup ids', () => {
    const key = analysisKey('a+b/c', 'heard');
    expect(key).not.toContain('a+b/c');
    expect(parseAnalysisKey(key)).toEqual({ id: 'a+b/c', field: 'heard' });
    expect(parseAnalysisKey('analysis.json')).toBeNull();
  });
  it('builds signatures from the chosen part keys and mix policy', () => {
    const song = (more: Partial<Song> = {}) => ({ id: 's', instrumental: 't', vocals: 'v', guitar: 'g', duration: 120, ...more }) as Song;
    expect(songAudioSignature(song())).toBe(songAudioSignature(song()));
    expect(songAudioSignature(song({ guitar: 'g2' }))).not.toBe(songAudioSignature(song()));
    expect(medleyAudioSignature({ track: 'joined', duration: 300 })).not.toBe(medleyAudioSignature({ track: 'joined', duration: 301 }));
    const set = {
      songs: [song()],
      medleys: { 'a+b': { audio: { track: 'joined', duration: 300, marks: [] } } },
    } as unknown as OrpheusSet;
    expect(analysisAudioFor(set, 's')).toBe(songAudioSignature(song()));
    expect(analysisAudioFor(set, 'a+b')).toBe(medleyAudioSignature({ track: 'joined', duration: 300 }));
    expect(analysisAudioFor(set, 'missing')).toBeUndefined();
  });
});

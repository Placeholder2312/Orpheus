import { describe, expect, it } from 'vitest';
import { isChordName } from './guitar';
import {
  chordsToHeard,
  convertLvChord,
  LV_MODEL,
  LV_PROCESSING_VERSION,
  lvErrorInfo,
  lvStageFraction,
} from './lvChordia';

const ROOTS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const QUALITIES = [
  'maj', 'min', 'dim', 'aug', '7', 'maj7', 'min7', 'dim7', 'hdim7',
  'maj9', 'min9', '9', '11', '13', 'sus2', 'sus4', 'sus4(b7)',
  'maj/3', 'maj/5', 'maj/2', 'maj/b7', 'min/5', 'min/b3', 'min/2', 'min/b7',
];

describe('LV-Chordia labels', () => {
  it('converts the full pinned 301-state dictionary to valid Orpheus chord names', () => {
    expect(ROOTS.length * QUALITIES.length + 1).toBe(301);
    expect(convertLvChord('N')).toBe('');
    for (const root of ROOTS) {
      for (const quality of QUALITIES) {
        const converted = convertLvChord(`${root}:${quality}`);
        expect(converted, `${root}:${quality}`).not.toBe('');
        expect(isChordName(converted), `${root}:${quality} -> ${converted}`).toBe(true);
      }
    }
  });
  it('spells qualities and slash basses in the app style', () => {
    expect(convertLvChord('C:maj')).toBe('C');
    expect(convertLvChord('A:min')).toBe('Am');
    expect(convertLvChord('C:min7')).toBe('Cm7');
    expect(convertLvChord('C:maj7')).toBe('Cmaj7');
    expect(convertLvChord('C:dim')).toBe('Cdim');
    expect(convertLvChord('C:dim7')).toBe('Cdim7');
    expect(convertLvChord('C:hdim7')).toBe('Cm7b5');
    expect(convertLvChord('C:sus4')).toBe('Csus4');
    expect(convertLvChord('C:sus4(b7)')).toBe('C7sus4');
    expect(convertLvChord('C:maj/3')).toBe('C/E');
    expect(convertLvChord('C:maj/5')).toBe('C/G');
    expect(convertLvChord('C:maj/2')).toBe('C/D');
    expect(convertLvChord('C:maj/b7')).toBe('C/Bb');
    expect(convertLvChord('C:min/b3')).toBe('Cm/Eb');
    expect(convertLvChord('C:min/b7')).toBe('Cm/Bb');
    expect(convertLvChord('C#:min/b7')).toBe('C#m/B');
    expect(convertLvChord('Bb:min/b7')).toBe('Bbm/Ab');
    expect(convertLvChord('H:maj')).toBe('');
    expect(convertLvChord('C:unknown')).toBe('');
  });
  it('turns intervals into a change-only heard timeline and keeps no-chord empty', () => {
    const heard = chordsToHeard([
      { start_time: 0, end_time: 1, chord: 'C:maj' },
      { start_time: 1, end_time: 2, chord: 'C:maj' },
      { start_time: 2, end_time: 3, chord: 'N' },
      { start_time: 3, end_time: 4, chord: 'A:min' },
      { start_time: 4, end_time: 5, chord: 'A:min/5' },
    ]);
    expect(heard).toEqual([
      [0, 'C'],
      [2, ''],
      [3, 'Am'],
      [4, 'Am/E'],
    ]);
    expect(chordsToHeard([])).toEqual([]);
    const capped = chordsToHeard(
      [
        { start_time: 0, end_time: 1, chord: 'C:maj' },
        { start_time: 1, end_time: 2, chord: 'D:maj' },
        { start_time: 2, end_time: 3, chord: 'E:maj' },
        { start_time: 3, end_time: 4, chord: 'F:maj' },
      ],
      2,
    );
    expect(capped.length).toBeLessThanOrEqual(2);
    expect(capped[0]).toEqual([0, 'C']);
    expect(capped[capped.length - 1]).toEqual([3, 'F']);
  });
});

describe('LV-Chordia errors and progress', () => {
  it('marks integrity failures for cache clearing and keeps messages short', () => {
    const mismatch = lvErrorInfo('LV SHA256 mismatch for https://example.test/x', 'model');
    expect(mismatch).toMatchObject({ fatal: true, clearCache: true });
    expect(mismatch.message).toContain('safety check');
    expect(lvErrorInfo('Soxr binary identity mismatch', 'model')).toMatchObject({ fatal: true, clearCache: true });
    expect(lvErrorInfo('LV tuning-plan metadata mismatch', 'tuning')).toMatchObject({ fatal: true, clearCache: true });
    expect(lvErrorInfo('LV kernel byte count mismatch', 'tuning')).toMatchObject({ fatal: true, clearCache: true });
    expect(lvErrorInfo('LV artifact download failed: HTTP 404', 'model')).toMatchObject({
      fatal: true,
      clearCache: false,
      message: 'Could not load the chord model (HTTP 404). Check your connection and try again.',
    });
    expect(lvErrorInfo('Could not download the chord model. Check your connection and try again.', 'model')).toMatchObject({
      fatal: true,
      clearCache: false,
    });
    expect(lvErrorInfo('something odd', 'model')).toMatchObject({ fatal: true, clearCache: false });
    expect(lvErrorInfo('bad pcm', 'cqt')).toMatchObject({ fatal: false, clearCache: false });
  });
  it('stays within schema limits and maps progress stages forward', () => {
    expect(LV_MODEL.length).toBeLessThanOrEqual(64);
    expect(LV_PROCESSING_VERSION.length).toBeGreaterThan(0);
    expect(LV_PROCESSING_VERSION.length).toBeLessThanOrEqual(64);
    const stages = ['model', 'tuning', 'cqt', 'inference', 'decoding', 'complete'];
    const points = stages.map((stage) => lvStageFraction(stage, 0.5));
    expect(points).toEqual([...points].sort((a, b) => a - b));
    expect(lvStageFraction('model', 0)).toBeLessThan(lvStageFraction('complete', 1));
    expect(lvStageFraction('unknown', 2)).toBe(1);
    expect(lvStageFraction('cqt', -1)).toBeLessThan(lvStageFraction('cqt', 1));
  });
});

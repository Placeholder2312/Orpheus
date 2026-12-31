import { describe, expect, it } from 'vitest';
import { validDataKey } from './restore';
import { isBackupKey } from './backup';

describe('backup keys', () => {
  it('leaves out audio, safety copies and the quota counter', () => {
    expect(isBackupKey('set.json')).toBe(true);
    expect(isBackupKey('chords.json')).toBe(true);
    expect(isBackupKey('audio/a.mp3')).toBe(false);
    expect(isBackupKey('prev/set.json')).toBe(false);
    expect(isBackupKey('quota.json')).toBe(false);
  });
  it('only restores plain data key names', () => {
    expect(validDataKey('analysis.json')).toBe(true);
    expect(validDataKey('analysis/a%2Bb/grid.json')).toBe(true);
    expect(validDataKey('../x')).toBe(false);
    expect(validDataKey('audio/a.mp3')).toBe(false);
    expect(validDataKey('prev/set.json')).toBe(false);
    expect(validDataKey('')).toBe(false);
  });
});

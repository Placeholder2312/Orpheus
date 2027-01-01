import { describe, expect, it } from 'vitest';
import { editorKeys, songKeys } from './songKeys';

describe('editor keys', () => {
  it('performs in the MP3 key unless another is chosen', () => {
    expect(songKeys({ mp3: 2, performance: null })).toEqual({ tonic: 2, audioTonic: null });
    expect(songKeys({ mp3: 2, performance: 2 })).toEqual({ tonic: 2, audioTonic: null });
  });
  it('keeps both keys when they differ', () => {
    expect(songKeys({ mp3: 2, performance: 4 })).toEqual({ tonic: 4, audioTonic: 2 });
  });
  it('leaves saved songs as they were', () => {
    for (const saved of [{ tonic: null, audioTonic: null }, { tonic: 0, audioTonic: null }, { tonic: 7, audioTonic: 0 }, { tonic: 0, audioTonic: 11 }]) {
      expect(songKeys(editorKeys(saved))).toEqual(saved);
    }
  });
});

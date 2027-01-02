import { describe, expect, it } from 'vitest';
import { saveEach } from './saveEach';

describe('saving a Mashup lyric by lyric', () => {
  it('says which songs were saved when the second fails', async () => {
    const saved: string[] = [];
    const run = saveEach(['One', 'Two', 'Three'], (name) => name, async (name) => {
      if (name === 'Two') throw new Error('Server busy.');
      saved.push(name);
    });
    await expect(run).rejects.toThrow('Saved One. Not saved: Two, Three. Server busy. Press Save to try again.');
    expect(saved).toEqual(['One']);
  });
});

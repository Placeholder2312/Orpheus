import { describe, expect, it } from 'vitest';
import { createAudioCache } from './processAudio';

const buffer = (name: string): AudioBuffer => ({ duration: 1, name } as unknown as AudioBuffer);

describe('shared audio cache', () => {
  it('decodes a part once while both worklists hold it, then frees it', async () => {
    const calls: string[] = [];
    const cache = createAudioCache(async (key) => {
      calls.push(key);
      return buffer(key);
    });
    const [beat, chord] = await Promise.all([cache.acquire(['a-v']), cache.acquire(['a-v'])]);
    expect(calls).toEqual(['a-v']);
    expect(beat.buffers[0]).toBe(chord.buffers[0]);
    beat.release();
    beat.release(); // releasing twice is harmless
    chord.release();
    await cache.acquire(['a-v']);
    expect(calls).toEqual(['a-v', 'a-v']);
  });
  it('releases its hold when stopped mid-read and drops failed reads', async () => {
    let resolveFirst: (value: AudioBuffer) => void = () => undefined;
    let attempts = 0;
    const cache = createAudioCache((key) => {
      attempts++;
      if (attempts === 1) {
        return new Promise<AudioBuffer>((resolve) => {
          resolveFirst = resolve;
        });
      }
      if (attempts === 2) return Promise.reject(new Error('offline'));
      return Promise.resolve(buffer(key));
    });
    const controller = new AbortController();
    const pending = cache.acquire(['a-v'], controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow('stopped');
    resolveFirst(buffer('late'));
    await cache.acquire(['a-v']).catch(() => undefined);
    const lease = await cache.acquire(['a-v']);
    expect(lease.buffers[0]).toBeTruthy();
    lease.release();
    expect(attempts).toBe(3);
  });
});

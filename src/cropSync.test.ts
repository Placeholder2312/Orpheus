import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readCrop, replaceCrops, writeCrop } from './crop';
import type { Song } from './types';

const song = { id: 'a', duration: 100 } as Song;

describe('a trim the server did not take', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    vi.stubGlobal('navigator', { onLine: true });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('survives a reload of the server copy and is sent again until accepted', async () => {
    const fetch = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetch);
    expect(await writeCrop('a', { start: 5, end: 50 })).toBe(false);
    replaceCrops({});
    expect(readCrop(song)).toEqual({ start: 5, end: 50 });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    replaceCrops({});
    expect(readCrop(song)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

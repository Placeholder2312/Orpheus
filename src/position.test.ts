import { beforeEach, describe, expect, it } from 'vitest';
import { getStoredPosition, POSITION_MAX_AGE_MS, storePosition } from './music';

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  } as Storage;
});

describe('playback position memory', () => {
  it('remembers where a song stopped', () => {
    storePosition('a', 42.5, 200, 1000);
    expect(getStoredPosition('a', 200, 2000)).toBe(42.5);
  });

  it('forgets positions at the very start or end', () => {
    storePosition('a', 42, 200, 1000);
    storePosition('a', 0.4, 200, 1000);
    expect(getStoredPosition('a', 200, 2000)).toBe(0);
    storePosition('a', 199.5, 200, 1000);
    expect(getStoredPosition('a', 200, 2000)).toBe(0);
  });

  it('expires old positions and ignores bad data', () => {
    storePosition('a', 42, 200, 1000);
    expect(getStoredPosition('a', 200, 1000 + POSITION_MAX_AGE_MS + 1)).toBe(0);
    store.set('orpheus.pos.b', 'not json');
    expect(getStoredPosition('b', 200)).toBe(0);
  });

  it('keeps songs separate', () => {
    storePosition('a', 30, 200, 1000);
    expect(getStoredPosition('b', 200, 2000)).toBe(0);
  });
});

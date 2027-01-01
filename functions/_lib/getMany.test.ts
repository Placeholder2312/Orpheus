import { describe, expect, it } from 'vitest';
import { getMany } from './shared';

describe('getMany', () => {
  it('reads 100 keys per request when storage offers it', async () => {
    const calls: number[] = [];
    const env = { STORE: { get: async (keys: string | string[]) => (calls.push(Array.isArray(keys) ? keys.length : 1), new Map((keys as string[]).map((k) => [k, k === 'a' ? 'x' : null]))) } } as never;
    const names = ['a', ...Array.from({ length: 150 }, (_, i) => `k${i}`)];
    const out = await getMany(env, names);
    expect(calls).toEqual([100, 51]);
    expect(out.get('a')).toBe('x');
    expect(out.get('k3')).toBeNull();
  });
  it('falls back to one read each otherwise', async () => {
    const env = { STORE: { get: async (key: string) => (key === 'a' ? 'x' : null) } } as never;
    const out = await getMany(env, ['a', 'b']);
    expect(out.get('a')).toBe('x');
    expect(out.get('b')).toBeNull();
  });
});

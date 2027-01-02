import { describe, expect, it } from 'vitest';
import { onRequestPut } from './analysis';
import { onRequestGet } from './set';

function fakeEnv(initial: Record<string, string> = {}) {
  const data: Record<string, string> = {
    'set.json': JSON.stringify({ version: 1, accidentals: 'sharp', a4: 440, songs: [{ id: 'a', title: 'A' }] }),
    ...initial,
  };
  const STORE = {
    get: async (key: string) => data[key] ?? null,
    put: async (key: string, value: string) => void (data[key] = value),
    list: async ({ prefix = '', cursor }: { prefix?: string; cursor?: string } = {}) => {
      const names = Object.keys(data).filter((key) => key.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const page = names.slice(start, start + 2);
      const next = start + 2 < names.length ? String(start + 2) : undefined;
      return { keys: page.map((name) => ({ name })), list_complete: next === undefined, ...(next ? { cursor: next } : {}) };
    },
  };
  return { STORE, data } as never;
}
const run = (fn: unknown, context: unknown) => (fn as (c: unknown) => Promise<Response>)(context);
const put = (env: never, body: unknown) =>
  run(onRequestPut, { env, request: new Request('https://x.test/api/analysis', { method: 'PUT', headers: { Origin: 'https://x.test' }, body: JSON.stringify(body) }) });
const analysis = async (env: never) => ((await (await run(onRequestGet, { env, request: new Request('https://x.test/api/set') })).json()) as { analysis: Record<string, { grid?: Record<string, unknown>; heard?: Record<string, unknown> }> }).analysis;

describe('analysis', () => {
  it('keeps the beat and heard chords for every device', async () => {
    const env = fakeEnv();
    const body = { id: 'a', grid: { bpm: 100, start: 1.5, bars: [1.5, 3.9] }, heard: { seconds: 200, heard: [[0, 'Am'], [2.4, 'F']] } };
    expect((await put(env, body)).status).toBe(200);
    expect(await analysis(env)).toEqual({ a: { grid: body.grid, heard: body.heard } });
  });
  it('refuses nonsense and unknown songs', async () => {
    const env = fakeEnv();
    expect((await put(env, { id: 'a', grid: { bpm: 'fast' } })).status).toBe(400);
    expect((await put(env, { id: 'zzz', grid: { bpm: 100, start: 1 } })).status).toBe(404);
    expect((await put(env, { id: 'a', heard: { seconds: 10, heard: [[0, 'C'.repeat(33)]] } })).status).toBe(400);
  });
  it('adds a processed beat without losing the heard chords', async () => {
    const env = fakeEnv();
    const heard = { seconds: 200, heard: [[0, 'Am']] };
    await put(env, { id: 'a', heard });
    expect((await put(env, { items: [{ id: 'a', grid: { bpm: 90, start: 2 } }] })).status).toBe(200);
    expect(await analysis(env)).toEqual({ a: { grid: { bpm: 90, start: 2 }, heard } });
    expect((await put(env, { items: [{ id: 'zzz', grid: { bpm: 90, start: 2 } }] })).status).toBe(404);
  });
  it('keeps a deep chord result when a fast one arrives later, and keeps long chord names', async () => {
    const env = fakeEnv();
    const deep = { seconds: 200, heard: [[0, 'C#maj7#11']], source: 'lv-chordia', model: 'lv1', processingVersion: 'lv-chordia:v1', audioSignature: 'sig-a', complete: true };
    const fast = { seconds: 200, heard: [[0, 'C']], source: 'rubato', model: 'v13', processingVersion: 'rubato:v1', audioSignature: 'sig-a', complete: true };
    await put(env, { id: 'a', heard: deep });
    await put(env, { id: 'a', heard: fast });
    expect((await analysis(env)).a.heard).toEqual(deep);
  });
  it('lets a new recording replace a deep result made for the old audio', async () => {
    const env = fakeEnv();
    await put(env, { id: 'a', heard: { seconds: 200, heard: [[0, 'C']], source: 'lv-chordia', audioSignature: 'sig-old', complete: true } });
    const fresh = { seconds: 200, heard: [[0, 'G']], source: 'rubato', audioSignature: 'sig-new', complete: true };
    await put(env, { id: 'a', heard: fresh });
    expect((await analysis(env)).a.heard).toEqual(fresh);
  });
  it('never overwrites a hand-corrected grid with an automatic one', async () => {
    const env = fakeEnv();
    const hand = { bpm: 90, start: 1, by: 'hand', audioSignature: 'sig-a' };
    await put(env, { id: 'a', grid: hand });
    await put(env, { id: 'a', grid: { bpm: 120, start: 0, model: 2, audioSignature: 'sig-a' } });
    expect((await analysis(env)).a.grid).toEqual(hand);
  });
  it('keeps grid and heard saves that happen at the same time', async () => {
    const env = fakeEnv();
    const grid = { bpm: 90, start: 2, model: 2, audioSignature: 'sig-a' };
    const heard = { seconds: 50, heard: [[0, 'G']], source: 'rubato', audioSignature: 'sig-a' };
    await Promise.all([put(env, { id: 'a', grid }), put(env, { id: 'a', heard })]);
    expect(await analysis(env)).toEqual({ a: { grid, heard } });
  });
  it('reads the old single-file analysis and lets per-song results win', async () => {
    const legacy = {
      a: { grid: { bpm: 90, start: 1 }, heard: { seconds: 100, heard: [[0, 'C']] } },
      b: { grid: { bpm: 80, start: 0, model: 2 } },
    };
    const env = fakeEnv({ 'analysis.json': JSON.stringify(legacy) });
    const fast = { seconds: 100, heard: [[0, 'G']], source: 'rubato', audioSignature: 'sig', complete: true };
    await put(env, { id: 'a', heard: fast });
    const stored = await analysis(env);
    expect(stored.a.grid).toEqual(legacy.a.grid);
    expect(stored.a.heard).toEqual(fast);
    expect(stored.b.grid).toEqual(legacy.b.grid);
  });

  it('preserves overlapping analysis updates for different songs', async () => {
    const data: Record<string, string> = {
      'set.json': JSON.stringify({ version: 1, accidentals: 'sharp', a4: 440, songs: [{ id: 'a' }, { id: 'b' }] }),
      'analysis.json': '{}',
    };
    let reads = 0;
    let release!: () => void;
    const bothRead = new Promise<void>((resolve) => { release = resolve; });
    const env = {
      STORE: {
        get: async (key: string) => {
          const snapshot = data[key] ?? null;
          if (key === 'analysis.json') {
            reads++;
            if (reads === 2) release();
            await bothRead;
          }
          return snapshot;
        },
        put: async (key: string, value: string) => void (data[key] = value),
        list: async ({ prefix }: { prefix: string }) => ({ keys: Object.keys(data).filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
      },
    } as never;

    const responses = await Promise.all([
      put(env, { id: 'a', grid: { bpm: 90, start: 1 } }),
      put(env, { id: 'b', grid: { bpm: 100, start: 2 } }),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const set = (await (await run(onRequestGet, { env, request: new Request('https://x.test/api/set') })).json()) as { analysis: unknown };
    expect(set.analysis).toEqual({ a: { grid: { bpm: 90, start: 1 } }, b: { grid: { bpm: 100, start: 2 } } });
  });
});

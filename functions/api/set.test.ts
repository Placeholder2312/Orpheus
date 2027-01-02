import { afterEach, describe, expect, it, vi } from 'vitest';
import { onRequestGet } from './set';
import type { Env } from '../_lib/shared';

const AUXILIARY_KEYS = [
  'lyrics.json',
  'singers.json',
  'community.json',
  'medleys.json',
  'chords.json',
  'markers.json',
  'analysis.json',
  'crops.json',
] as const;

const STORED_SET = JSON.stringify({
  version: 3,
  accidentals: 'sharp',
  a4: 440,
  songs: [{ id: 's1', title: 'Stored song', lyrics: 'Old words', singers: ['Original'] }],
});

function fakeEnv(values: Record<string, string> = {}, failures: Set<string> = new Set()): Env {
  return {
    STORE: {
      get: async (key: string) => {
        if (failures.has(key)) throw new Error(`KV read failed for ${key}`);
        return values[key] ?? null;
      },
      list: async ({ prefix }: { prefix: string }) => ({ keys: Object.keys(values).filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
    },
  } as unknown as Env;
}

function get(env: Env, url = 'https://orpheus.test/api/set'): Promise<Response> {
  return (onRequestGet as unknown as (context: { request: Request; env: Env }) => Promise<Response>)({ request: new Request(url), env });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GET /api/set', () => {
  it('caches background set reads briefly at the edge but leaves normal API responses uncached', async () => {
    const values = { 'set.json': STORED_SET };
    const store = {
      get: vi.fn(async (key: string | string[]) => {
        if (Array.isArray(key)) return new Map(key.map((name) => [name, values[name as keyof typeof values] ?? null]));
        return values[key as keyof typeof values] ?? null;
      }),
      list: vi.fn(async ({ prefix }: { prefix: string }) => ({ keys: Object.keys(values).filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true })),
    };
    const entries = new Map<string, Response>();
    const cache = {
      match: vi.fn(async (request: Request) => entries.get(request.url)?.clone()),
      put: vi.fn(async (request: Request, response: Response) => { entries.set(request.url, response.clone()); }),
    };
    vi.stubGlobal('caches', { default: cache });
    const env = { STORE: store } as unknown as Env;
    const url = 'https://orpheus.test/api/set?background=1';

    const first = await get(env, url);
    const firstBody = await first.json();
    const readsAfterMiss = store.get.mock.calls.length;
    expect(readsAfterMiss).toBeGreaterThan(0);
    expect(first.headers.get('Cache-Control')).toBe('no-store');
    expect([...entries.values()][0]?.headers.get('Cache-Control')).toBe('public, max-age=10');

    const second = await get(env, url);
    expect(await second.json()).toEqual(firstBody);
    expect(store.get).toHaveBeenCalledTimes(readsAfterMiss);
    expect(cache.match).toHaveBeenCalledTimes(2);

    const fresh = await get(env);
    expect(await fresh.json()).toEqual(firstBody);
    expect(fresh.headers.get('Cache-Control')).toBe('no-store');
    expect(cache.match).toHaveBeenCalledTimes(2);
  });

  it('returns the default set only when set.json is genuinely absent', async () => {
    const response = await get(fakeEnv());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      version: 0,
      accidentals: 'sharp',
      a4: 440,
      songs: [],
    });
  });

  it.each([
    ['malformed JSON', '{'],
    ['invalid set shape', JSON.stringify({ version: 3, songs: 'not an array' })],
    ['null document', 'null'],
  ])('fails closed when set.json is %s', async (_description, stored) => {
    const response = await get(fakeEnv({ 'set.json': stored }));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: 'Stored set data is unavailable or invalid.',
    });
  });

  it('fails closed when the main set read throws', async () => {
    const response = await get(fakeEnv({}, new Set(['set.json'])));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: 'Stored set data is unavailable or invalid.',
    });
  });

  it.each(AUXILIARY_KEYS)('fails closed when reading %s throws', async (key) => {
    const response = await get(fakeEnv({ 'set.json': STORED_SET }, new Set([key])));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: 'Stored set data is unavailable or invalid.',
    });
  });

  it.each(AUXILIARY_KEYS)('fails closed when %s contains invalid JSON', async (key) => {
    const response = await get(fakeEnv({ 'set.json': STORED_SET, [key]: '{' }));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: 'Stored set data is unavailable or invalid.',
    });
  });

  it.each(AUXILIARY_KEYS)('fails closed when %s has the wrong top-level shape', async (key) => {
    const response = await get(fakeEnv({ 'set.json': STORED_SET, [key]: 'null' }));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: 'Stored set data is unavailable or invalid.',
    });
  });

  it('reads only existing per-song optional records instead of probing every possible key', async () => {
    const values: Record<string, string> = {
      'set.json': JSON.stringify({ version: 3, accidentals: 'sharp', a4: 440, songs: [{ id: 's1' }, { id: 's2' }] }),
      'community.json': '[]',
      'shared/v1/chords/s1': JSON.stringify({ value: { text: 'G', tonic: 7 } }),
      'analysis/s1/grid.json': JSON.stringify({ bpm: 120, start: 0 }),
    };
    const requested: string[] = [];
    const listed: string[] = [];
    const store = {
      get: vi.fn(async (key: string | string[]) => {
        if (Array.isArray(key)) {
          requested.push(...key);
          return new Map(key.filter((name) => values[name] !== undefined).map((name) => [name, values[name]]));
        }
        requested.push(key);
        return values[key] ?? null;
      }),
      list: vi.fn(async ({ prefix }: { prefix: string }) => {
        listed.push(prefix);
        return { keys: Object.keys(values).filter((name) => name.startsWith(prefix)).map((name) => ({ name })), list_complete: true };
      }),
    };
    const response = await get({ STORE: store } as unknown as Env);
    expect(response.status).toBe(200);
    const body = await response.json() as { chords: Record<string, { text: string }>; analysis: Record<string, { grid?: { bpm: number } }> };

    expect(body.chords).toEqual({ s1: { text: 'G', tonic: 7 } });
    expect(body.analysis).toEqual({ s1: { grid: { bpm: 120, start: 0 } } });
    expect(listed).toEqual(expect.arrayContaining(['shared/v1/', 'analysis/']));
    expect(store.list).toHaveBeenCalledTimes(2);
    expect(requested).not.toContain('shared/v1/chords/s2');
    expect(requested).not.toContain('analysis/s2/grid.json');
    expect(requested).not.toContain('analysis/s2/heard.json');
    expect(requested.some((name) => name.startsWith('shared/v1/') && !values[name])).toBe(false);
    expect(requested.some((name) => name.startsWith('analysis/') && !values[name])).toBe(false);
  });

  it('fails closed when the optional-record inventory cannot be listed', async () => {
    const env = {
      STORE: {
        get: async (key: string) => key === 'set.json' ? STORED_SET : null,
        list: async () => { throw new Error('KV list failed'); },
      },
    } as unknown as Env;
    const response = await get(env);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Stored set data is unavailable or invalid.' });
  });

  it('serves a valid set and its valid auxiliary documents', async () => {
    const response = await get(fakeEnv({
      'set.json': STORED_SET,
      'lyrics.json': JSON.stringify({ s1: { text: 'Updated words', updated: 1 } }),
      'singers.json': JSON.stringify({ s1: ['Other singer'] }),
      'community.json': '[]',
      'medleys.json': '{}',
      'chords.json': '{}',
      'markers.json': '{}',
      'analysis.json': '{}',
      'crops.json': '{}',
    }));

    expect(response.status).toBe(200);
    const body = await response.json() as { songs: Array<{ lyrics: string; singers: string[] }> };
    expect(body.songs[0]).toMatchObject({ lyrics: 'Updated words', singers: ['Other singer'] });
  });
});

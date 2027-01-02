import { describe, expect, it } from 'vitest';
import { onRequestPut } from './chords';
import { onRequestGet } from './set';

function fakeEnv(initial: Record<string, string> = {}) {
  const data: Record<string, string> = { 'set.json': JSON.stringify({ version: 1, accidentals: 'sharp', a4: 440, songs: [{ id: 'a', title: 'A' }] }), ...initial };
  const env = { STORE: { get: async (key: string) => data[key] ?? null, put: async (key: string, value: string) => void (data[key] = value), list: async ({ prefix }: { prefix: string }) => ({ keys: Object.keys(data).filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true }) } } as never;
  return { env, data };
}
const run = (fn: unknown, context: unknown) => (fn as (c: unknown) => Promise<Response>)(context);
const put = (env: never, body: unknown, origin = 'https://x.test') =>
  run(onRequestPut, { env, request: new Request('https://x.test/api/chords', { method: 'PUT', headers: { Origin: origin }, body: JSON.stringify(body) }) });
const chords = async (env: never) => ((await (await run(onRequestGet, { env, request: new Request('https://x.test/api/set') })).json()) as { chords: unknown }).chords;

describe('chords', () => {
  it('saves chords with the key they were typed in, and empty text removes them', async () => {
    const { env } = fakeEnv();
    expect((await put(env, { id: 'a', text: 'C  G', tonic: 0 })).status).toBe(200);
    expect(await chords(env)).toEqual({ a: { text: 'C  G', tonic: 0 } });
    await put(env, { id: 'a', text: '  ' });
    expect(await chords(env)).toEqual({});
  });
  it('rejects unknown songs, huge text and other sites', async () => {
    const { env } = fakeEnv();
    expect((await put(env, { id: 'zzz', text: 'C' })).status).toBe(404);
    expect((await put(env, { id: 'a', text: 'x'.repeat(20001) })).status).toBe(413);
    expect((await put(env, { id: 'a', text: 'C' }, 'https://evil.test')).status).toBe(403);
  });

  it('preserves concurrent chord edits to different songs', async () => {
    const data: Record<string, string> = {
      'set.json': JSON.stringify({ version: 1, accidentals: 'sharp', a4: 440, songs: [{ id: 'a' }, { id: 'b' }] }),
      'chords.json': '{}',
    };
    let reads = 0;
    let release!: () => void;
    const bothRead = new Promise<void>((resolve) => { release = resolve; });
    const env = {
      STORE: {
        get: async (key: string) => {
          const snapshot = data[key] ?? null;
          if (key === 'chords.json') {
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
      put(env, { id: 'a', text: 'Am' }),
      put(env, { id: 'b', text: 'F' }),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const set = (await (await run(onRequestGet, { env, request: new Request('https://x.test/api/set') })).json()) as { chords: Record<string, { text: string }> };
    expect(set.chords).toEqual({ a: { text: 'Am', tonic: null }, b: { text: 'F', tonic: null } });
  });

  it('refuses to write if the legacy chord document is corrupt', async () => {
    const { env, data } = fakeEnv({ 'chords.json': '{' });
    expect((await put(env, { id: 'a', text: 'Am' })).status).toBe(503);
    expect(data['chords.json']).toBe('{');
    expect(Object.keys(data).some((key) => key.startsWith('shared/v1/chords/'))).toBe(false);
  });

  it('refuses to replace a corrupt per-song record', async () => {
    const { env, data } = fakeEnv({ 'shared/v1/chords/a': '{' });
    expect((await put(env, { id: 'a', text: 'Am' })).status).toBe(503);
    expect(data['shared/v1/chords/a']).toBe('{');
  });

  it('keeps other legacy song records visible while one record is updated', async () => {
    const { env } = fakeEnv({ 'chords.json': JSON.stringify({ a: { text: 'C', tonic: 0 }, b: { text: 'G', tonic: 7 } }) });
    expect((await put(env, { id: 'a', text: 'Am', tonic: 9 })).status).toBe(200);
    expect(await chords(env)).toEqual({ a: { text: 'Am', tonic: 9 }, b: { text: 'G', tonic: 7 } });
  });
});

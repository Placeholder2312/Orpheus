import { describe, expect, it } from 'vitest';
import { onRequestPut } from './chords';
import { onRequestGet } from './set';

function fakeEnv() {
  const data: Record<string, string> = { 'set.json': JSON.stringify({ version: 1, accidentals: 'sharp', a4: 440, songs: [{ id: 'a', title: 'A' }] }) };
  return { STORE: { get: async (key: string) => data[key] ?? null, put: async (key: string, value: string) => void (data[key] = value) } } as never;
}
const run = (fn: unknown, context: unknown) => (fn as (c: unknown) => Promise<Response>)(context);
const put = (env: never, body: unknown, origin = 'https://x.test') =>
  run(onRequestPut, { env, request: new Request('https://x.test/api/chords', { method: 'PUT', headers: { Origin: origin }, body: JSON.stringify(body) }) });
const chords = async (env: never) => ((await (await run(onRequestGet, { env })).json()) as { chords: unknown }).chords;

describe('chords', () => {
  it('saves chords with the key they were typed in, and empty text removes them', async () => {
    const env = fakeEnv();
    expect((await put(env, { id: 'a', text: 'C  G', tonic: 0 })).status).toBe(200);
    expect(await chords(env)).toEqual({ a: { text: 'C  G', tonic: 0 } });
    await put(env, { id: 'a', text: '  ' });
    expect(await chords(env)).toEqual({});
  });
  it('rejects unknown songs, huge text and other sites', async () => {
    const env = fakeEnv();
    expect((await put(env, { id: 'zzz', text: 'C' })).status).toBe(404);
    expect((await put(env, { id: 'a', text: 'x'.repeat(20001) })).status).toBe(413);
    expect((await put(env, { id: 'a', text: 'C' }, 'https://evil.test')).status).toBe(403);
  });
});

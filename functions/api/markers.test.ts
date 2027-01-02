import { describe, expect, it } from 'vitest';
import { onRequestPut } from './markers';
import { onRequestGet } from './set';

function fakeEnv() {
  const data: Record<string, string> = { 'set.json': JSON.stringify({ version: 1, accidentals: 'sharp', a4: 440, songs: [{ id: 'a', title: 'A' }] }) };
  return { STORE: { get: async (key: string) => data[key] ?? null, put: async (key: string, value: string) => void (data[key] = value), list: async ({ prefix }: { prefix: string }) => ({ keys: Object.keys(data).filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true }) } } as never;
}
const run = (fn: unknown, context: unknown) => (fn as (c: unknown) => Promise<Response>)(context);
const put = (env: never, body: unknown) =>
  run(onRequestPut, { env, request: new Request('https://x.test/api/markers', { method: 'PUT', headers: { Origin: 'https://x.test' }, body: JSON.stringify(body) }) });
const markers = async (env: never) => ((await (await run(onRequestGet, { env, request: new Request('https://x.test/api/set') })).json()) as { markers: unknown }).markers;

describe('markers', () => {
  it('keeps sorted, tidy times for everyone, and an empty list removes them', async () => {
    const env = fakeEnv();
    expect((await put(env, { id: 'a', markers: [{ t: 30.04 }, { t: 12 }, { t: 12.01 }, { t: -1 }, { t: 'x' }] })).status).toBe(200);
    expect(await markers(env)).toEqual({ a: [{ t: 12 }, { t: 30 }] });
    await put(env, { id: 'a', markers: [] });
    expect(await markers(env)).toEqual({});
  });
  it('refuses songs that do not exist', async () => {
    expect((await put(fakeEnv(), { id: 'zzz', markers: [{ t: 1 }] })).status).toBe(404);
  });
});

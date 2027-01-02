import { describe, expect, it } from 'vitest';
import { onRequestPut } from './crops';
import { onRequestGet } from './set';

function fakeEnv() {
  const data: Record<string, string> = { 'set.json': JSON.stringify({ version: 1, accidentals: 'sharp', a4: 440, songs: [{ id: 'a', title: 'A' }] }) };
  return { STORE: { get: async (key: string) => data[key] ?? null, put: async (key: string, value: string) => void (data[key] = value), list: async ({ prefix }: { prefix: string }) => ({ keys: Object.keys(data).filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true }) } } as never;
}
const run = (fn: unknown, context: unknown) => (fn as (c: unknown) => Promise<Response>)(context);
const put = (env: never, body: unknown) => run(onRequestPut, { env, request: new Request('https://x.test/api/crops', { method: 'PUT', headers: { Origin: 'https://x.test' }, body: JSON.stringify(body) }) });
const crops = async (env: never) => ((await (await run(onRequestGet, { env, request: new Request('https://x.test/api/set') })).json()) as { crops: unknown }).crops;

describe('crops', () => {
  it('keeps where a song starts and stops for everyone, and null puts it back', async () => {
    const env = fakeEnv();
    expect((await put(env, { id: 'a', crop: { start: 12.345, end: 200 } })).status).toBe(200);
    expect(await crops(env)).toEqual({ a: { start: 12.35, end: 200 } });
    await put(env, { id: 'a', crop: null });
    expect(await crops(env)).toEqual({});
  });
  it('refuses a cut shorter than a second and unknown songs', async () => {
    const env = fakeEnv();
    expect((await put(env, { id: 'a', crop: { start: 10, end: 10.5 } })).status).toBe(400);
    expect((await put(env, { id: 'zzz', crop: { start: 1, end: 9 } })).status).toBe(404);
  });
});

import { describe, expect, it } from 'vitest';
import { onRequestGet, onRequestPut } from './tabs';

function fakeEnv() {
  const data: Record<string, string> = { 'set.json': JSON.stringify({ version: 1, songs: [{ id: 'a' }] }) };
  return {
    STORE: {
      get: async (key: string) => data[key] ?? null,
      put: async (key: string, value: string) => {
        data[key] = value;
      },
      list: async ({ prefix }: { prefix: string }) => ({ keys: Object.keys(data).filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
    },
  } as never;
}
const call = (fn: unknown, env: never, url: string, init?: RequestInit) =>
  (fn as (c: unknown) => Promise<Response>)({ env, request: new Request(url, init) });
const put = (env: never, body: unknown, origin = 'https://x.test') =>
  call(onRequestPut, env, 'https://x.test/api/tabs', { method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body) });

describe('tabs', () => {
  it('saves and reads back a song\'s tabs', async () => {
    const env = fakeEnv();
    expect((await put(env, { id: 'a', text: 'e|--0--|\r\nB|--1--|' })).status).toBe(200);
    const body = (await (await call(onRequestGet, env, 'https://x.test/api/tabs?id=a')).json()) as { text: string };
    expect(body.text).toBe('e|--0--|\nB|--1--|');
    expect(((await (await call(onRequestGet, env, 'https://x.test/api/tabs?id=b')).json()) as { text: string }).text).toBe('');
  });
  it('rejects unknown songs, bad bodies, huge text and other sites', async () => {
    const env = fakeEnv();
    expect((await put(env, { id: 'zzz', text: 'x' })).status).toBe(404);
    expect((await put(env, { id: 'a' })).status).toBe(400);
    expect((await put(env, { id: 'a', text: 'x'.repeat(20001) })).status).toBe(413);
    expect((await put(env, { id: 'a', text: 'x' }, 'https://evil.test')).status).toBe(403);
  });
});

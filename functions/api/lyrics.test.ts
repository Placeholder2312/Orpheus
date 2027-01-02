import { describe, expect, it } from 'vitest';
import { onRequestPut } from './lyrics';
import { onRequestGet } from './set';

function fakeEnv(initial: Record<string, string>) {
  const data = { ...initial };
  return {
    data,
    env: {
      STORE: {
        get: async (key: string) => data[key] ?? null,
        put: async (key: string, value: string) => {
          data[key] = value;
        },
        list: async ({ prefix }: { prefix: string }) => ({ keys: Object.keys(data).filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
      },
    } as never,
  };
}

const set = JSON.stringify({ version: 1, accidentals: 'sharp', a4: 440, songs: [{ id: 'a', title: 'A', lyrics: 'one\n\ntwo' }] });

function put(env: never, body: unknown, origin = 'https://x.test') {
  const request = new Request('https://x.test/api/lyrics', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify(body),
  });
  return (onRequestPut as unknown as (c: unknown) => Promise<Response>)({ request, env });
}

describe('singer lyric edits', () => {
  it('shows up in the set for everyone', async () => {
    const { env } = fakeEnv({ 'set.json': set });
    expect((await put(env, { id: 'a', text: 'one' })).status).toBe(200);
    const response = await (onRequestGet as unknown as (c: unknown) => Promise<Response>)({ env, request: new Request('https://x.test/api/set') });
    const body = (await response.json()) as { songs: { lyrics: string }[] };
    expect(body.songs[0].lyrics).toBe('one');
  });
  it('rejects unknown songs, bad bodies, huge text and other sites', async () => {
    const { env } = fakeEnv({ 'set.json': set });
    expect((await put(env, { id: 'zzz', text: 'x' })).status).toBe(404);
    expect((await put(env, { id: 'a' })).status).toBe(400);
    expect((await put(env, { id: 'a', text: 'x'.repeat(20001) })).status).toBe(413);
    expect((await put(env, { id: 'a', text: 'x' }, 'https://evil.test')).status).toBe(403);
  });
});

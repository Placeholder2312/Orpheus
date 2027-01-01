import { describe, expect, it } from 'vitest';
import { onRequestPut } from './medley';

const set = JSON.stringify({ version: 1, songs: [{ id: 'a' }, { id: 'b' }] });

function fakeEnv() {
  const data: Record<string, string> = { 'set.json': set };
  const env = {
    ADMIN_PASSWORD: 'secret',
    STORE: {
      get: async (key: string) => data[key] ?? null,
      put: async (key: string, value: string) => {
        data[key] = value;
      },
      list: async ({ prefix }: { prefix: string }) => ({ keys: Object.keys(data).filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
    },
  };
  return { data, env };
}

function put(env: unknown, body: unknown, headers: Record<string, string> = {}) {
  const request = new Request('https://x.test/api/medley', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return (onRequestPut as unknown as (c: unknown) => Promise<Response>)({ request, env });
}

const audio = { vocals: 'audio/joined.mp3', duration: 20, marks: [{ start: 8, next: 12 }] };
const admin = { Authorization: 'Bearer secret' };

describe('joined recording', () => {
  it('needs the admin password, and can be removed', async () => {
    const { env } = fakeEnv();
    expect((await put(env, { id: 'a+b', audio })).status).toBe(401);
    const saved = await put(env, { id: 'a+b', audio }, admin);
    expect(await saved.json()).toEqual({ medley: { audio } });
    const removed = await put(env, { id: 'a+b', audio: null }, admin);
    expect(await removed.json()).toEqual({ medley: {} });
  });

  it('rejects unknown songs and marks out of range', async () => {
    const { env } = fakeEnv();
    expect((await put(env, { id: 'a+z', audio }, admin)).status).toBe(404);
    expect((await put(env, { id: 'a+b', audio: { ...audio, marks: [{ start: 8, next: 30 }] } }, admin)).status).toBe(400);
  });

  it('can remove a kept recording after one of its songs has gone', async () => {
    const { data, env } = fakeEnv();
    await put(env, { id: 'a+b', audio }, admin);
    data['set.json'] = JSON.stringify({ version: 2, songs: [{ id: 'a' }] });
    expect((await put(env, { id: 'a+b', audio }, admin)).status).toBe(404);
    expect((await put(env, { id: 'a+b', audio: null }, admin)).status).toBe(200);
  });
});

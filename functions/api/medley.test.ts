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

describe('medley edits', () => {
  it('lets singers edit lyrics but only the admin change the recording', async () => {
    const { env } = fakeEnv();
    expect((await put(env, { id: 'a+b', text: { songs: ['x', ''] } })).status).toBe(200);
    expect((await put(env, { id: 'a+b', audio })).status).toBe(401);
    const saved = await put(env, { id: 'a+b', audio }, admin);
    expect(saved.status).toBe(200);
    const body = (await saved.json()) as { medley: { text: { songs: string[] }; audio: unknown } };
    expect(body.medley.text.songs).toEqual(['x', '']);
    expect(body.medley.audio).toEqual(audio);
  });

  it('rejects unknown songs and marks out of range', async () => {
    const { env } = fakeEnv();
    expect((await put(env, { id: 'a+z', text: { songs: [] } })).status).toBe(404);
    expect((await put(env, { id: 'a+b', audio: { ...audio, marks: [{ start: 8, next: 30 }] } }, admin)).status).toBe(400);
  });
});

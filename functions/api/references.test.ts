import { describe, expect, it } from 'vitest';
import { onRequestGet, onRequestPut } from './references';

function fakeEnv(initial: Record<string, string> = {}) {
  const data: Record<string, string> = { ...initial };
  const deleted: string[] = [];
  return {
    data,
    deleted,
    env: {
      ADMIN_PASSWORD: 'secret',
      STORE: {
        get: async (key: string) => data[key] ?? null,
        put: async (key: string, value: string) => void (data[key] = value),
        delete: async (key: string) => {
          delete data[key];
          deleted.push(key);
        },
        list: async ({ prefix }: { prefix: string }) => ({
          keys: Object.keys(data).filter((key) => key.startsWith(prefix)).map((name) => ({ name })),
          list_complete: true,
        }),
      },
    } as never,
  };
}

const request = (method: string, body?: unknown, admin = true) =>
  new Request('https://x.test/api/references', {
    method,
    headers: { 'Content-Type': 'application/json', ...(admin ? { Authorization: 'Bearer secret' } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const get = (env: never) => (onRequestGet as unknown as (c: unknown) => Promise<Response>)({ env, request: request('GET', undefined, false) });
const put = (env: never, body: unknown, admin = true) =>
  (onRequestPut as unknown as (c: unknown) => Promise<Response>)({ env, request: request('PUT', body, admin) });

const song = {
  id: 'ref-a',
  title: 'A',
  tracks: [
    { name: 'Lead', key: 'audio/a-12345678.mp3' },
    { name: 'Backing', key: 'audio/b-12345678.mp3' },
  ],
  duration: 120,
  tonic: 0,
  mode: 'major',
  lyrics: '',
};

describe('reference endpoints', () => {
  it('returns an empty list when none are saved and the saved list otherwise', async () => {
    const { env } = fakeEnv();
    expect(await (await get(env)).json()).toEqual({ references: [] });
    expect((await put(env, { references: [song] })).status).toBe(200);
    expect(await (await get(env)).json()).toEqual({ references: [{ ...song, audioTonic: null }] });
  });

  it('rejects malformed reference documents instead of treating them as empty', async () => {
    const { env } = fakeEnv({ 'references.json': '{' });
    expect((await get(env)).status).toBe(503);
    const bad = fakeEnv({ 'references.json': JSON.stringify([{ ...song, tracks: [] }]) });
    expect((await get(bad.env)).status).toBe(503);
  });

  it('requires the admin password and valid tracks to save', async () => {
    const { env, data } = fakeEnv();
    expect((await put(env, { references: [song] }, false)).status).toBe(401);
    expect((await put(env, { references: [{ ...song, tracks: [] }] })).status).toBe(400);
    expect(data['references.json']).toBeUndefined();
  });

  it('frees removed audio but keeps files another song or reference uses', async () => {
    const { env, data, deleted } = fakeEnv({
      'references.json': JSON.stringify([
        song,
        { ...song, id: 'ref-b', tracks: [{ name: 'One', key: 'audio/c-12345678.mp3' }] },
      ]),
      'set.json': JSON.stringify({ version: 1, accidentals: 'sharp', a4: 440, songs: [{ id: 's', instrumental: 'audio/b-12345678.mp3' }] }),
      'audio/a-12345678.mp3': 'a',
      'audio/b-12345678.mp3': 'b',
      'audio/c-12345678.mp3': 'c',
    });
    const response = await put(env, { references: [{ ...song, id: 'ref-b', tracks: [{ name: 'One', key: 'audio/c-12345678.mp3' }] }] });
    expect(response.status).toBe(200);
    expect(deleted).toEqual(['audio/a-12345678.mp3']);
    expect(data['audio/b-12345678.mp3']).toBe('b');
    expect(data['audio/c-12345678.mp3']).toBe('c');
  });

  it('does not overwrite a damaged document when saving', async () => {
    const { env, data } = fakeEnv({ 'references.json': '{' });
    expect((await put(env, { references: [song] })).status).toBe(503);
    expect(data['references.json']).toBe('{');
  });
});

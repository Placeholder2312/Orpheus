import { describe, expect, it } from 'vitest';
import { onRequestDelete, onRequestGet } from './bin';
import { onRequestPut } from './set';

const song = (id: string, vocals: string, extra: Record<string, unknown> = {}) => ({
  id, title: id, singers: [], tonic: null, audioTonic: null, mode: null, instrumental: '', vocals, guitar: '', duration: 20, lyrics: '', transition: false, ...extra,
});

function fakeEnv(data: Record<string, string>) {
  return {
    data,
    env: {
      ADMIN_PASSWORD: 'secret',
      STORE: {
        get: async (key: string) => data[key] ?? null,
        put: async (key: string, value: string) => void (data[key] = value),
        delete: async (key: string) => void delete data[key],
        list: async ({ prefix }: { prefix: string }) => ({ keys: Object.keys(data).filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
      },
    },
  };
}

async function call(handler: unknown, env: unknown, method = 'GET', body?: unknown) {
  const request = new Request('https://x.test/api/admin/x', {
    method,
    headers: { Authorization: 'Bearer secret', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const response = await (handler as (c: unknown) => Promise<Response>)({ request, env });
  return (await response.json()) as { files: { key: string; record?: { part: string } }[]; deleted: string[] };
}

describe('recycle bin', () => {
  it('collects a removed song, and never deletes a file in use', async () => {
    const set = { version: 1, accidentals: 'sharp', a4: 440, songs: [song('a', 'audio/a.mp3'), song('b', 'audio/b.mp3')] };
    const { env, data } = fakeEnv({ 'set.json': JSON.stringify(set), 'audio/a.mp3': 'x', 'audio/b.mp3': 'x' });
    expect((await call(onRequestGet, env)).files).toEqual([]);
    await call(onRequestPut, env, 'PUT', { ...set, songs: [set.songs[0]] });
    const { files } = await call(onRequestGet, env);
    expect(files.map((f) => [f.key, f.record?.part])).toEqual([['audio/b.mp3', 'vocals']]);
    const { deleted } = await call(onRequestDelete, env, 'DELETE', { keys: ['audio/a.mp3', 'audio/b.mp3'] });
    expect(deleted).toEqual(['audio/b.mp3']);
    expect(Object.keys(data).filter((k) => k.startsWith('audio/'))).toEqual(['audio/a.mp3']);
  });

  it('keeps a joined recording until the trainer removes it, even after its songs are unlinked', async () => {
    const songs = [song('a', 'audio/a.mp3', { transition: true }), song('b', 'audio/b.mp3')];
    const medleys = JSON.stringify({ 'a+b': { audio: { vocals: 'audio/j.mp3', duration: 40, marks: [] } } });
    const store = { 'set.json': JSON.stringify({ songs }), 'medleys.json': medleys, 'audio/j.mp3': 'x' };
    const unlinked = JSON.stringify({ songs: [songs[1], songs[0]] });
    expect((await call(onRequestGet, fakeEnv({ ...store, 'set.json': unlinked }).env)).files).toEqual([]);
    const removed = JSON.stringify({ 'a+b': {} });
    expect((await call(onRequestGet, fakeEnv({ ...store, 'medleys.json': removed }).env)).files).toHaveLength(1);
  });

  it('lists nothing when the set cannot be read', async () => {
    const { env } = fakeEnv({ 'set.json': '{broken', 'audio/a.mp3': 'x' });
    expect((await call(onRequestGet, env)).files).toBeUndefined();
  });
});

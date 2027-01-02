import { describe, expect, it } from 'vitest';
import { onRequestPost } from './add';
import { onRequestGet } from '../set';

function fakeEnv(initial: Record<string, string> = {}) {
  const data: Record<string, string> = {
    'set.json': JSON.stringify({ version: 1, accidentals: 'sharp', a4: 440, songs: [] }),
    ...initial,
  };
  const env = {
    STORE: {
      get: async (key: string, type?: string) => type === 'stream' ? { cancel: async () => {} } : data[key] ?? null,
      put: async (key: string, value: string) => void (data[key] = value),
      list: async ({ prefix }: { prefix: string }) => ({ keys: Object.keys(data).filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
    },
  } as never;
  return { env, data };
}

function post(env: never, id: string, title: string) {
  const request = new Request('https://x.test/api/community/add', {
    method: 'POST',
    headers: { Origin: 'https://x.test', 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, title, instrumental: 'audio/a-11111111.mp3', duration: 30 }),
  });
  return (onRequestPost as unknown as (context: unknown) => Promise<Response>)({ env, request });
}

describe('community songs', () => {
  it('keeps overlapping additions to different songs and safely retries the same id', async () => {
    const data: Record<string, string> = {
      'set.json': JSON.stringify({ version: 1, accidentals: 'sharp', a4: 440, songs: [] }),
    };
    let reads = 0;
    let release!: () => void;
    const bothRead = new Promise<void>((resolve) => { release = resolve; });
    const env = {
      STORE: {
        get: async (key: string, type?: string) => {
          if (type === 'stream') return { cancel: async () => {} };
          const snapshot = data[key] ?? null;
          if (key === 'community.json') {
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
    const idA = `c${'1'.repeat(32)}`;
    const idB = `c${'2'.repeat(32)}`;

    const first = await Promise.all([post(env, idA, 'First'), post(env, idB, 'Second')]);
    expect(first.map((response) => response.status)).toEqual([201, 201]);
    expect((await post(env, idA, 'First')).status).toBe(201);
    expect((await post(env, idA, 'Changed title')).status).toBe(409);

    const set = (await (await (onRequestGet as unknown as (context: unknown) => Promise<Response>)({ env, request: new Request('https://x.test/api/set') })).json()) as { community: { id: string; title: string }[] };
    expect(set.community).toHaveLength(2);
    expect(set.community).toEqual(expect.arrayContaining([{ id: idA, title: 'First', addedBy: '', tonic: null, mode: null, instrumental: 'audio/a-11111111.mp3', vocals: '', duration: 30, lyrics: '', singers: [], added: expect.any(Number) }, { id: idB, title: 'Second', addedBy: '', tonic: null, mode: null, instrumental: 'audio/a-11111111.mp3', vocals: '', duration: 30, lyrics: '', singers: [], added: expect.any(Number) }]));
  });

  it('refuses to write while the legacy community document is corrupt', async () => {
    const { env, data } = fakeEnv({ 'community.json': '{' });
    const id = `c${'3'.repeat(32)}`;
    expect((await post(env, id, 'Damaged')).status).toBe(503);
    expect(data['community.json']).toBe('{');
    expect(Object.keys(data).some((key) => key.startsWith('shared/v1/community/'))).toBe(false);
  });
});

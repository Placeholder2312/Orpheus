import { describe, expect, it } from 'vitest';
import { onRequestGet } from '../set';
import { onRequestPut } from './set';

describe('admin set updates shared overrides', () => {
  it('clears only the changed song records and leaves the legacy documents intact', async () => {
    const data: Record<string, string> = {
      'set.json': JSON.stringify({
        version: 3,
        accidentals: 'sharp',
        a4: 440,
        songs: [{ id: 'a', title: 'A', singers: ['Old'], tonic: 0, mode: 'major', instrumental: '', vocals: '', guitar: '', duration: 30, lyrics: 'Old lyrics' }],
      }),
      'lyrics.json': JSON.stringify({ a: { text: 'Singer lyrics', updated: 1 } }),
      'singers.json': JSON.stringify({ a: ['Singer'] }),
    };
    const oldLyrics = data['lyrics.json'];
    const oldSingers = data['singers.json'];
    const env = {
      ADMIN_PASSWORD: 'secret',
      STORE: {
        get: async (key: string) => data[key] ?? null,
        put: async (key: string, value: string) => void (data[key] = value),
        delete: async (key: string) => void delete data[key],
        list: async ({ prefix }: { prefix: string }) => ({ keys: Object.keys(data).filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
      },
    } as never;
    const request = new Request('https://x.test/api/admin/set', {
      method: 'PUT',
      headers: { Authorization: 'Bearer secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accidentals: 'sharp',
        a4: 440,
        songs: [{ id: 'a', title: 'A', singers: ['Admin'], tonic: 0, mode: 'major', instrumental: '', vocals: '', guitar: '', duration: 30, lyrics: 'Admin lyrics' }],
      }),
    });

    expect((await (onRequestPut as unknown as (context: unknown) => Promise<Response>)({ env, request })).status).toBe(200);
    const response = await (onRequestGet as unknown as (context: unknown) => Promise<Response>)({ env, request: new Request('https://x.test/api/set') });
    const set = await response.json() as { songs: { lyrics: string; singers: string[] }[] };
    expect(set.songs[0]).toMatchObject({ lyrics: 'Admin lyrics', singers: ['Admin'] });
    expect(data['lyrics.json']).toBe(oldLyrics);
    expect(data['singers.json']).toBe(oldSingers);
    expect(data['shared/v1/lyrics/a']).toBe(JSON.stringify({ deleted: true }));
    expect(data['shared/v1/singers/a']).toBe(JSON.stringify({ deleted: true }));
  });
});

import { describe, expect, it } from 'vitest';
import { usedAudio } from '../../_lib/bin';
import { onRequestPut } from './set';

const song = { id: 'a', title: 'A', singers: [], tonic: null, mode: null, instrumental: 'audio/a.mp3', duration: 10 };

describe('save for later', () => {
  it('keeps a hidden song and its files, even when an older dashboard saves', async () => {
    const store = new Map<string, string>();
    const env = { ADMIN_PASSWORD: 'pw', STORE: { get: async (k: string) => store.get(k) ?? null, put: async (k: string, v: string) => void store.set(k, v) } };
    const put = (body: object) =>
      onRequestPut({ env, request: new Request('https://x/api/admin/set', { method: 'PUT', headers: { Authorization: 'Bearer pw' }, body: JSON.stringify({ accidentals: 'sharp', ...body }) }) } as never);
    await put({ songs: [song] });
    await put({ songs: [], later: [song] });
    await put({ songs: [] });
    expect(JSON.parse(store.get('set.json')!).later).toHaveLength(1);
    expect(await usedAudio(env as never)).toContain('audio/a.mp3');
    expect(store.get('bin.json') ?? '').not.toContain('audio/a.mp3');
  });
});

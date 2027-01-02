import { describe, expect, it } from 'vitest';
import { usedAudio } from '../../_lib/bin';
import { onRequestPut } from './set';

const song = { id: 'a', title: 'A', singers: [], tonic: null, mode: null, instrumental: 'audio/a.mp3', duration: 10 };

describe('save for later', () => {
  it('keeps a hidden song and its files, even when an older dashboard saves', async () => {
    const store = new Map<string, string>();
    const env = { ADMIN_PASSWORD: 'pw', STORE: { get: async (k: string) => store.get(k) ?? null, put: async (k: string, v: string) => void store.set(k, v), list: async ({ prefix }: { prefix: string }) => ({ keys: [...store.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true }) } };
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

describe('joined recordings', () => {
  it('stay in use after their songs are unlinked, so the bin never offers to delete them', async () => {
    const data: Record<string, string> = {
      'set.json': JSON.stringify({ version: 1, songs: [{ id: 'a' }] }),
      'medleys.json': JSON.stringify({ 'a+b': { audio: { vocals: 'audio/joined.mp3', duration: 20, marks: [{ start: 8, next: 12 }] } } }),
    };
    const env = { STORE: { get: async (k: string) => data[k] ?? null, list: async ({ prefix }: { prefix: string }) => ({ keys: Object.keys(data).filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true }) } };
    expect(await usedAudio(env as never)).toContain('audio/joined.mp3');
  });

  it('keeps the final track MP3 in use, including when the record is missing', async () => {
    const data: Record<string, string> = {
      'set.json': JSON.stringify({ version: 1, songs: [] }),
      'final.json': JSON.stringify({
        vocals: 'audio/final-vocals.mp3',
        instruments: 'audio/final-instruments.mp3',
        duration: 100,
        sections: [{ id: 'a', kind: 'song', songId: 'x', start: 0 }],
      }),
    };
    const env = { STORE: { get: async (k: string) => data[k] ?? null, list: async ({ prefix }: { prefix: string }) => ({ keys: Object.keys(data).filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true }) } };
    expect(await usedAudio(env as never)).toContain('audio/final-vocals.mp3');
    expect(await usedAudio(env as never)).toContain('audio/final-instruments.mp3');
    data['final.json'] = JSON.stringify({ audio: 'audio/final.mp3', duration: 100, sections: [{ id: 'a', kind: 'song', songId: 'x', start: 0 }] });
    expect(await usedAudio(env as never)).toContain('audio/final.mp3');
    delete data['final.json'];
    expect(await usedAudio(env as never)).not.toContain('audio/final-vocals.mp3');
  });
});

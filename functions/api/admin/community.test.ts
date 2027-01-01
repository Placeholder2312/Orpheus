import { describe, expect, it } from 'vitest';
import { onRequestDelete } from './community';

const song = (id: string, instrumental: string, vocals: string) => ({ id, title: id, singers: [], tonic: null, mode: null, instrumental, vocals, duration: 10 });

describe('removing a singers song', () => {
  it('keeps audio another song still plays, and frees the rest', async () => {
    const store = new Map<string, string>([
      ['community.json', JSON.stringify([song('a', 'audio/x-11111111.mp3', 'audio/shared-22222222.mp3'), song('b', 'audio/y-33333333.mp3', 'audio/shared-22222222.mp3')])],
      ['audio/x-11111111.mp3', 'x'],
      ['audio/shared-22222222.mp3', 's'],
    ]);
    const env = {
      ADMIN_PASSWORD: 'pw',
      STORE: {
        get: async (k: string) => store.get(k) ?? null,
        put: async (k: string, v: string) => void store.set(k, v),
        delete: async (k: string) => void store.delete(k),
        list: async ({ prefix }: { prefix: string }) => ({ keys: [...store.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
      },
    };
    const res = await onRequestDelete({ env, request: new Request('https://x/api/admin/community?id=a', { method: 'DELETE', headers: { Authorization: 'Bearer pw' } }) } as never);
    expect(res.status).toBe(200);
    expect(store.has('audio/x-11111111.mp3')).toBe(false);
    expect(store.has('audio/shared-22222222.mp3')).toBe(true);
  });
});

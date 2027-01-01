import { describe, expect, it } from 'vitest';
import { onRequestPost, onRequestPut, validDataKey } from './restore';
import { sharedRecordKey } from '../../_lib/shared';
import { isBackupKey } from './backup';

describe('backup keys', () => {
  it('leaves out audio, safety copies and the quota counter', () => {
    expect(isBackupKey('set.json')).toBe(true);
    expect(isBackupKey('chords.json')).toBe(true);
    expect(isBackupKey('audio/a.mp3')).toBe(false);
    expect(isBackupKey('prev/set.json')).toBe(false);
    expect(isBackupKey('quota.json')).toBe(false);
  });
  it('only restores plain data key names', () => {
    expect(validDataKey('analysis.json')).toBe(true);
    expect(validDataKey('analysis/a%2Bb/grid.json')).toBe(true);
    expect(validDataKey('../x')).toBe(false);
    expect(validDataKey('audio/a.mp3')).toBe(false);
    expect(validDataKey('prev/set.json')).toBe(false);
    expect(validDataKey('')).toBe(false);
  });
});

describe('restoring audio', () => {
  const put = async (bytes: Uint8Array) => {
    const stored: string[] = [];
    const STORE = { getWithMetadata: async () => ({ value: null }), put: async (key: string) => void stored.push(key) };
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3])));
    const hash = [...digest.slice(0, 4)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const request = new Request(`https://x/api/admin/restore?key=audio/abc-${hash}.mp3`, { method: 'PUT', headers: { Authorization: 'Bearer p' }, body: bytes as BodyInit });
    const response = await onRequestPut({ request, env: { STORE, ADMIN_PASSWORD: 'p' } } as never);
    return { status: response.status, stored: stored.length };
  };

  it('stores a file that matches the checksum in its name', async () => {
    expect(await put(new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3]))).toEqual({ status: 200, stored: 1 });
  });

  it('refuses a file with a changed byte', async () => {
    expect(await put(new Uint8Array([0x49, 0x44, 0x33, 1, 2, 4]))).toEqual({ status: 422, stored: 0 });
  });
});

describe('restoring data', () => {
  it('removes edits made after the backup and keeps a copy of each', async () => {
    const store = new Map([
      ['set.json', '{"songs":[]}'],
      ['chords.json', '{}'],
      ['bin.json', '{}'],
      ['shared/v1/lyrics/s1', '{"value":{"text":"newer"}}'],
      ['shared/v1/lyrics/s2', '{"value":{"text":"newer too"}}'],
    ]);
    const STORE = {
      get: async (name: string) => store.get(name) ?? null,
      put: async (name: string, value: string) => void store.set(name, value),
      delete: async (name: string) => void store.delete(name),
      list: async ({ prefix }: { prefix: string }) => ({ keys: [...store.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
    };
    const kv = { 'set.json': '{"songs":[]}', 'shared/v1/lyrics/s1': '{"value":{"text":"at backup"}}' };
    const request = new Request('https://x/api/admin/restore', { method: 'POST', headers: { Authorization: 'Bearer p' }, body: JSON.stringify({ kv }) });
    const response = await onRequestPost({ request, env: { STORE, ADMIN_PASSWORD: 'p' } } as never);
    expect(response.status).toBe(200);
    expect(store.get('shared/v1/lyrics/s1')).toBe('{"value":{"text":"at backup"}}');
    expect(store.has('shared/v1/lyrics/s2')).toBe(false);
    expect(store.get('prev/shared/v1/lyrics/s2')).toBe('{"value":{"text":"newer too"}}');
    expect(store.has('chords.json')).toBe(false);
    expect(store.has('bin.json')).toBe(true);
  });

  it('accepts the record key of any song id', () => {
    expect(validDataKey(sharedRecordKey('lyrics', "x (1)'s ~!*.mp3"))).toBe(true);
  });
});

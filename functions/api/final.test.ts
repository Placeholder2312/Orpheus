import { describe, expect, it } from 'vitest';
import { onRequestDelete, onRequestGet, onRequestPut } from './final';

function fakeEnv() {
  const data: Record<string, string> = {};
  const env = {
    ADMIN_PASSWORD: 'secret',
    STORE: {
      get: async (key: string) => data[key] ?? null,
      put: async (key: string, value: string) => {
        data[key] = value;
      },
      delete: async (key: string) => {
        delete data[key];
      },
    },
  };
  return { data, env };
}

const admin = { Authorization: 'Bearer secret' };

function put(env: unknown, body: unknown, headers: Record<string, string> = {}) {
  const request = new Request('https://x.test/api/final', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return (onRequestPut as unknown as (c: unknown) => Promise<Response>)({ request, env });
}

function get(env: unknown) {
  const request = new Request('https://x.test/api/final', { method: 'GET' });
  return (onRequestGet as unknown as (c: unknown) => Promise<Response>)({ request, env });
}

function del(env: unknown, headers: Record<string, string> = {}) {
  const request = new Request('https://x.test/api/final', { method: 'DELETE', headers });
  return (onRequestDelete as unknown as (c: unknown) => Promise<Response>)({ request, env });
}

const sections = [
  { id: 's1', kind: 'song', songId: 'a', label: 'First', start: 0 },
  { id: 's2', kind: 'break', label: 'Break', start: 60 },
  { id: 's3', kind: 'song', songId: 'b', start: 90 },
];

const record = {
  vocals: 'audio/final-vocals.mp3',
  instruments: 'audio/final-instruments.mp3',
  duration: 300,
  sections,
};

const legacy = { audio: 'audio/final.mp3', duration: 300, sections };

describe('final track', () => {
  it('saves and reads back a valid record', async () => {
    const { env } = fakeEnv();
    expect(await (await get(env)).json()).toEqual({ final: null });
    const saved = await put(env, { final: record }, admin);
    expect(saved.status).toBe(200);
    expect(await (await get(env)).json()).toEqual({ final: record });
  });

  it('keeps reading an older single-track record', async () => {
    const { data, env } = fakeEnv();
    data['final.json'] = JSON.stringify(legacy);
    expect(await (await get(env)).json()).toEqual({ final: legacy });
  });

  it('rejects bad or missing track keys', async () => {
    const { env } = fakeEnv();
    expect((await put(env, { final: { ...record, vocals: 'audio/bad name.mp3' } }, admin)).status).toBe(400);
    expect((await put(env, { final: { ...record, instruments: 'https://x/y.mp3' } }, admin)).status).toBe(400);
    expect((await put(env, { final: { duration: 300, sections, vocals: 'audio/only-vocals.mp3' } }, admin)).status).toBe(400);
    expect((await put(env, { final: { duration: 300, sections } }, admin)).status).toBe(400);
    expect((await put(env, { final: { ...legacy, audio: 'audio/bad name.mp3' } }, admin)).status).toBe(400);
  });

  it('rejects starts that do not go up', async () => {
    const { env } = fakeEnv();
    const sections = [record.sections[0], { ...record.sections[1], start: 0 }, record.sections[2]];
    expect((await put(env, { final: { ...record, sections } }, admin)).status).toBe(400);
    const notZero = [{ ...record.sections[0], start: 5 }, record.sections[1], record.sections[2]];
    expect((await put(env, { final: { ...record, sections: notZero } }, admin)).status).toBe(400);
    const pastEnd = [record.sections[0], { ...record.sections[1], start: 300 }];
    expect((await put(env, { final: { ...record, sections: pastEnd } }, admin)).status).toBe(400);
  });

  it('rejects duplicate or missing section ids', async () => {
    const { env } = fakeEnv();
    const duplicate = [record.sections[0], { ...record.sections[1], id: 's1' }, record.sections[2]];
    expect((await put(env, { final: { ...record, sections: duplicate } }, admin)).status).toBe(400);
    const missing = [{ ...record.sections[0], id: '' }, record.sections[1], record.sections[2]];
    expect((await put(env, { final: { ...record, sections: missing } }, admin)).status).toBe(400);
  });

  it('refuses changes without the admin password and can delete', async () => {
    const { env } = fakeEnv();
    expect((await put(env, { final: record })).status).toBe(401);
    expect((await del(env)).status).toBe(401);
    await put(env, { final: record }, admin);
    expect((await del(env, admin)).status).toBe(200);
    expect(await (await get(env)).json()).toEqual({ final: null });
  });
});

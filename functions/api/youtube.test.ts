import { afterEach, describe, expect, it, vi } from 'vitest';
import { onRequestPost } from './youtube';

const run = (env: unknown, request: Request) => (onRequestPost as unknown as (context: unknown) => Promise<Response>)({ env, request });
const env = (extra: Record<string, unknown> = {}) => ({ STORE: {}, ...extra });
const post = (body: unknown, origin = 'https://app.test') =>
  new Request('https://app.test/api/youtube', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('YouTube Pages Function', () => {
  it('says so when YTDLP_URL is not configured', async () => {
    const response = await run(env(), post({ url: 'https://youtu.be/jNQXAC9IVRw' }));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ error: expect.stringContaining('not set up') });
  });

  it('forwards to the helper with the token and streams the MP3 back', async () => {
    const bytes = new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3]);
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(bytes, {
        status: 200,
        headers: {
          'content-type': 'audio/mpeg',
          'content-length': String(bytes.length),
          'content-disposition': 'inline; filename="youtube-audio.mp3"',
          'x-song-title': 'Me%20at%20the%20zoo',
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const response = await run(env({ YTDLP_URL: 'https://helper.test', YTDLP_TOKEN: 'secret' }), post({ url: 'https://youtu.be/jNQXAC9IVRw' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('audio/mpeg');
    expect(response.headers.get('x-song-title')).toBe('Me%20at%20the%20zoo');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://helper.test/api/youtube');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer secret');
    expect(JSON.parse(String(init.body))).toEqual({ url: 'https://youtu.be/jNQXAC9IVRw' });
  });

  it('accepts a full endpoint in YTDLP_URL', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(new Uint8Array([0x49, 0x44, 0x33, 1]), { status: 200, headers: { 'content-type': 'audio/mpeg' } }));
    vi.stubGlobal('fetch', fetchMock);
    await run(env({ YTDLP_URL: 'https://helper.test/custom/api/youtube' }), post({ url: 'https://youtu.be/jNQXAC9IVRw' }));
    expect(fetchMock.mock.calls[0][0]).toBe('https://helper.test/custom/api/youtube');
  });

  it('passes on the helper error text and treats helper auth failures as a server problem', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'That video is private.' }), { status: 422, headers: { 'content-type': 'application/json' } })));
    const response = await run(env({ YTDLP_URL: 'https://helper.test' }), post({ url: 'https://youtu.be/jNQXAC9IVRw' }));
    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({ error: 'That video is private.' });

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Unauthorized.' }), { status: 401, headers: { 'content-type': 'application/json' } })));
    const denied = await run(env({ YTDLP_URL: 'https://helper.test' }), post({ url: 'https://youtu.be/jNQXAC9IVRw' }));
    expect(denied.status).toBe(502);
    await expect(denied.json()).resolves.toMatchObject({ error: expect.stringContaining('YTDLP_TOKEN') });
  });

  it('blocks another site posting to it', async () => {
    const response = await run(env({ YTDLP_URL: 'https://helper.test' }), post({ url: 'https://youtu.be/jNQXAC9IVRw' }, 'https://evil.test'));
    expect(response.status).toBe(403);
  });
});

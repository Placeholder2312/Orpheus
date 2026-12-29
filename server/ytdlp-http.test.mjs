import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createYouTubeHandler } from './ytdlp-http.mjs';
import { YouTubeError } from './youtube.mjs';

const servers = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

async function serve(handler) {
  const server = http.createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const { port } = server.address();
  return `http://127.0.0.1:${port}/api/youtube`;
}

const post = (url, body, headers = {}) =>
  fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

describe('POST /api/youtube helper', () => {
  it('returns the MP3 and the encoded title', async () => {
    const download = vi.fn(async () => ({ bytes: Buffer.from([0x49, 0x44, 0x33, 1, 2, 3]), title: 'Me at the zoo' }));
    const url = await serve(createYouTubeHandler({ download }));
    const response = await post(url, { url: 'https://youtu.be/jNQXAC9IVRw' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('audio/mpeg');
    expect(response.headers.get('content-length')).toBe('6');
    expect(response.headers.get('x-song-title')).toBe('Me%20at%20the%20zoo');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3]));
    expect(download).toHaveBeenCalledWith('https://youtu.be/jNQXAC9IVRw', expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('rejects bad methods, content types, links and cross-site calls', async () => {
    const url = await serve(createYouTubeHandler({ download: vi.fn() }));
    expect((await fetch(url)).status).toBe(405);
    expect((await fetch(url, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })).status).toBe(415);
    expect((await post(url, { url: 'https://example.com/video' })).status).toBe(400);
    expect((await post(url, { url: 'https://youtu.be/jNQXAC9IVRw' }, { Origin: 'https://evil.test' })).status).toBe(403);
    expect((await post(url, {})).status).toBe(400);
  });

  it('requires the shared token when one is configured', async () => {
    const download = vi.fn(async () => ({ bytes: Buffer.from([0x49, 0x44, 0x33, 1]), title: 'Song' }));
    const url = await serve(createYouTubeHandler({ download, token: 'secret' }));
    expect((await post(url, { url: 'https://youtu.be/jNQXAC9IVRw' })).status).toBe(401);
    expect((await post(url, { url: 'https://youtu.be/jNQXAC9IVRw' }, { Authorization: 'Bearer wrong' })).status).toBe(401);
    expect((await post(url, { url: 'https://youtu.be/jNQXAC9IVRw' }, { Authorization: 'Bearer secret' })).status).toBe(200);
  });

  it('passes friendly download errors through', async () => {
    const download = vi.fn(async () => {
      throw new YouTubeError('W-PRIVATE', 'That video is private.', 422);
    });
    const url = await serve(createYouTubeHandler({ download }));
    const response = await post(url, { url: 'https://youtu.be/jNQXAC9IVRw' });
    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({ error: 'That video is private.' });
  });

  it('limits concurrent downloads', async () => {
    let release;
    const started = new Promise((resolve) => {
      release = resolve;
    });
    let finish;
    const download = vi.fn(
      () =>
        new Promise((resolve) => {
          release();
          finish = () => resolve({ bytes: Buffer.from([0x49, 0x44, 0x33, 1]), title: 'Song' });
        }),
    );
    const url = await serve(createYouTubeHandler({ download, maxActive: 1 }));
    const first = post(url, { url: 'https://youtu.be/jNQXAC9IVRw' });
    await started;
    const second = await post(url, { url: 'https://youtu.be/jNQXAC9IVRw' });
    expect(second.status).toBe(429);
    finish();
    expect((await first).status).toBe(200);
  });
});

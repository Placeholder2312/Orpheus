import { describe, expect, it, vi } from 'vitest';
import { fetchYouTubeAudio, isYouTubeUrl } from './youtube';

const MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00]);

function audioResponse(overrides: Record<string, string> = {}): Response {
  return new Response(MP3, {
    status: 200,
    headers: {
      'content-type': 'audio/mpeg',
      'content-length': String(MP3.length),
      'x-song-title': encodeURIComponent('Me at the zoo'),
      ...overrides,
    },
  });
}

describe('isYouTubeUrl', () => {
  it.each([
    'https://www.youtube.com/watch?v=jNQXAC9IVRw',
    'https://youtube.com/watch?v=jNQXAC9IVRw&t=5s',
    'https://youtu.be/jNQXAC9IVRw',
    'https://music.youtube.com/watch?v=jNQXAC9IVRw',
    'https://m.youtube.com/shorts/jNQXAC9IVRw',
    'https://www.youtube.com/live/jNQXAC9IVRw',
    'https://www.youtube-nocookie.com/embed/jNQXAC9IVRw',
  ])('accepts %s', (url) => {
    expect(isYouTubeUrl(url)).toBe(true);
  });

  it.each([
    '',
    'not a url',
    'https://vimeo.com/123456',
    'https://youtube.com.evil.test/watch?v=jNQXAC9IVRw',
    'https://youtube.com@evil.test/watch?v=jNQXAC9IVRw',
    'https://youtube.com:8443/watch?v=jNQXAC9IVRw',
    'https://www.youtube.com/playlist?list=PL12345',
    'https://www.youtube.com/watch?v=short',
    'javascript:alert(1)',
    'file:///etc/passwd',
  ])('rejects %s', (url) => {
    expect(isYouTubeUrl(url)).toBe(false);
  });
});

describe('fetchYouTubeAudio', () => {
  it('posts the link and turns the MP3 response into a File', async () => {
    const fetcher = vi.fn(async () => audioResponse());
    const progress: number[] = [];
    const result = await fetchYouTubeAudio(' https://youtu.be/jNQXAC9IVRw ', { fetcher: fetcher as unknown as typeof fetch, onProgress: (f) => progress.push(f) });
    expect(result.title).toBe('Me at the zoo');
    expect(result.file.name).toBe('Me at the zoo.mp3');
    expect(result.file.type).toBe('audio/mpeg');
    expect(new Uint8Array(await result.file.arrayBuffer())).toEqual(MP3);
    expect(progress.at(-1)).toBe(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/youtube');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ url: 'https://youtu.be/jNQXAC9IVRw' });
  });

  it('refuses a bad link before calling the server', async () => {
    const fetcher = vi.fn();
    await expect(fetchYouTubeAudio('', { fetcher })).rejects.toMatchObject({ code: 'W-URL' });
    await expect(fetchYouTubeAudio('https://example.com/song', { fetcher })).rejects.toMatchObject({ code: 'W-URL' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('shows the error text from the server', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ error: 'That video is private.' }), { status: 422, headers: { 'content-type': 'application/json' } }));
    await expect(fetchYouTubeAudio('https://youtu.be/jNQXAC9IVRw', { fetcher: fetcher as unknown as typeof fetch })).rejects.toMatchObject({
      code: 'W-422',
      message: 'That video is private.',
    });
  });

  it('rejects a response that is not an MP3 or is cut short', async () => {
    const html = vi.fn(async () => new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    await expect(fetchYouTubeAudio('https://youtu.be/jNQXAC9IVRw', { fetcher: html as unknown as typeof fetch })).rejects.toMatchObject({ code: 'W-YTDLP' });
    const short = vi.fn(async () => audioResponse({ 'content-length': '100' }));
    await expect(fetchYouTubeAudio('https://youtu.be/jNQXAC9IVRw', { fetcher: short as unknown as typeof fetch })).rejects.toMatchObject({ code: 'W-YTDLP' });
  });

  it('rejects audio over the 20 MB limit from its length header', async () => {
    const huge = vi.fn(async () => audioResponse({ 'content-length': String(20 * 1024 * 1024 + 1) }));
    await expect(fetchYouTubeAudio('https://youtu.be/jNQXAC9IVRw', { fetcher: huge as unknown as typeof fetch })).rejects.toMatchObject({ code: 'W-BIG' });
  });

  it('passes cancellation through as an abort', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.signal).toBe(controller.signal);
      throw new DOMException('Aborted', 'AbortError');
    });
    await expect(fetchYouTubeAudio('https://youtu.be/jNQXAC9IVRw', { signal: controller.signal, fetcher: fetcher as unknown as typeof fetch })).rejects.toMatchObject({ name: 'AbortError' });
  });
});

import { looksLikeMp3 } from './data';
import { AppError } from './errors';

export const MAX_YOUTUBE_BYTES = 20 * 1024 * 1024;

const YOUTUBE_HOSTS = new Set(['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com']);
const VIDEO_ID = /^[A-Za-z0-9_-]{6,20}$/;

/** Mirrors the server's allowlist so a pasted link can be checked before sending. */
export function isYouTubeUrl(value: string): boolean {
  const text = value.trim();
  if (!text || text.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0] ?? '';
    return VIDEO_ID.test(id);
  }
  if (!YOUTUBE_HOSTS.has(host)) return false;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length === 0) return false;
  if (parts[0] === 'watch') {
    const id = url.searchParams.get('v') ?? '';
    return VIDEO_ID.test(id);
  }
  if (['shorts', 'live', 'embed', 'v'].includes(parts[0])) {
    return Boolean(parts[1] && VIDEO_ID.test(parts[1]));
  }
  return false;
}

function cleanTitle(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
}

function fileName(title: string): string {
  const safe = title.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return `${safe || 'youtube-audio'}.mp3`;
}

function decodeTitle(header: string | null): string {
  if (!header) return '';
  try {
    return cleanTitle(decodeURIComponent(header));
  } catch {
    return cleanTitle(header);
  }
}

export interface YouTubeOptions {
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
  fetcher?: typeof fetch;
}

/**
 * Asks the server to turn a YouTube link into an MP3, then returns it as a
 * normal File. The Add a song page feeds that File into its existing reading,
 * key detection, vocal/backing separation and saving flow.
 */
export async function fetchYouTubeAudio(input: string, options: YouTubeOptions = {}): Promise<{ file: File; title: string }> {
  const url = input.trim();
  if (!url) throw new AppError('W-URL', 'Paste a YouTube link first.');
  if (!isYouTubeUrl(url)) throw new AppError('W-URL', 'That does not look like a YouTube link.');
  const fetcher = options.fetcher ?? fetch;

  let response: Response;
  try {
    response = await fetcher('/api/youtube', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
      signal: options.signal,
    });
  } catch (caught) {
    if (caught instanceof DOMException && caught.name === 'AbortError') throw caught;
    if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    throw new AppError('W-NET', 'Could not reach the server to fetch the YouTube audio.');
  }

  if (!response.ok) {
    let message = 'Could not download that YouTube video.';
    try {
      const data = (await response.json()) as { error?: unknown };
      if (typeof data.error === 'string' && data.error.trim()) message = data.error;
    } catch {
      // keep the default message when the server did not return JSON
    }
    throw new AppError(`W-${response.status}`, message);
  }

  const type = response.headers.get('content-type') ?? '';
  if (!/audio\/(mpeg|mp3)/i.test(type)) {
    throw new AppError('W-YTDLP', 'The server did not send an MP3.');
  }
  const expected = Number(response.headers.get('content-length')) || 0;
  if (expected > MAX_YOUTUBE_BYTES) {
    throw new AppError('W-BIG', 'The downloaded audio is over 20 MB. Try a shorter video.');
  }

  const chunks: Uint8Array[] = [];
  let received = 0;
  const push = (chunk: Uint8Array): void => {
    received += chunk.length;
    if (received > MAX_YOUTUBE_BYTES) {
      throw new AppError('W-BIG', 'The downloaded audio is over 20 MB. Try a shorter video.');
    }
    chunks.push(chunk);
    if (expected > 0) options.onProgress?.(Math.min(1, received / expected));
  };
  if (response.body) {
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) push(value);
      }
    } catch (caught) {
      if (caught instanceof AppError) {
        await reader.cancel().catch(() => {});
        throw caught;
      }
      throw caught;
    } finally {
      reader.releaseLock();
    }
  } else {
    push(new Uint8Array(await response.arrayBuffer()));
  }
  if (expected > 0 && received < expected) {
    throw new AppError('W-YTDLP', 'The download was cut short. Try again.');
  }
  const bytes = new Uint8Array(new ArrayBuffer(received));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  if (!looksLikeMp3(bytes)) throw new AppError('W-MP3', 'The downloaded file was not a valid MP3.');
  options.onProgress?.(1);
  const title = decodeTitle(response.headers.get('x-song-title'));
  return { file: new File([bytes], fileName(title), { type: 'audio/mpeg' }), title };
}

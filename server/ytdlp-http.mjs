/**
 * HTTP handler for POST /api/youtube.
 *
 * Used directly by the Vite dev server and by server/index.mjs for a
 * self-hosted yt-dlp helper. The Cloudflare Pages Function functions/api/youtube.ts
 * forwards to this handler on a helper server.
 */
import { downloadYouTubeAudio, isYouTubeUrl, YouTubeError } from './youtube.mjs';

const MAX_BODY_BYTES = 4096;

function sendJson(res, status, data, headers = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
    ...headers,
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        req.resume();
        reject(new YouTubeError('W-URL', 'The request is too large.', 413));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!tooLarge) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (error) => reject(error));
  });
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // server-to-server proxy
  const host = req.headers['x-forwarded-host'] ?? req.headers.host;
  try {
    return Boolean(host) && new URL(origin).host === String(host);
  } catch {
    return false;
  }
}

function hasToken(req, token) {
  if (!token) return true;
  const header = req.headers.authorization ?? '';
  const expected = `Bearer ${token}`;
  if (header.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= header.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

export function createYouTubeHandler(options = {}) {
  const maxActiveRaw = Number(options.maxActive ?? process.env.YTDLP_MAX_ACTIVE ?? 2);
  const maxActive = Number.isFinite(maxActiveRaw) && maxActiveRaw >= 1 ? Math.floor(maxActiveRaw) : 2;
  const token = options.token ?? process.env.YTDLP_TOKEN ?? '';
  const download = options.download ?? downloadYouTubeAudio;
  let active = 0;

  return async function handleYouTubeRequest(req, res) {
    if ((req.method ?? '').toUpperCase() !== 'POST') {
      sendJson(res, 405, { error: 'Method not allowed.' }, { allow: 'POST' });
      return;
    }
    if (!hasToken(req, token)) {
      sendJson(res, 401, { error: 'Unauthorized.' });
      return;
    }
    if (!sameOrigin(req)) {
      sendJson(res, 403, { error: 'Not allowed.' });
      return;
    }
    const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
    if (!contentType.startsWith('application/json')) {
      sendJson(res, 415, { error: 'Expected JSON.' });
      return;
    }
    if (active >= maxActive) {
      sendJson(res, 429, { error: 'The YouTube downloader is busy. Try again in a moment.' }, { 'retry-after': '10' });
      return;
    }

    let input;
    try {
      const raw = await readBody(req);
      const body = JSON.parse(raw);
      if (typeof body?.url !== 'string') {
        sendJson(res, 400, { error: 'Paste a YouTube link.' });
        return;
      }
      input = body.url.trim();
      if (!isYouTubeUrl(input)) {
        sendJson(res, 400, { error: 'Paste a valid YouTube link.' });
        return;
      }
    } catch (error) {
      if (error instanceof YouTubeError) sendJson(res, error.status, { error: error.message });
      else sendJson(res, 400, { error: 'Invalid JSON body.' });
      return;
    }

    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    req.on('aborted', onClose);
    res.on('close', onClose);
    active++;
    try {
      const result = await download(input, { signal: controller.signal });
      if (res.writableEnded || res.destroyed || controller.signal.aborted) return;
      let title;
      try {
        title = encodeURIComponent(String(result.title || 'YouTube audio').replace(/[\r\n]/g, ' ').slice(0, 80));
      } catch {
        title = 'YouTube%20audio';
      }
      res.writeHead(200, {
        'content-type': 'audio/mpeg',
        'content-length': result.bytes.length,
        'content-disposition': 'inline; filename="youtube-audio.mp3"',
        'cache-control': 'no-store',
        'x-song-title': title,
      });
      res.end(result.bytes);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof YouTubeError) {
        sendJson(res, error.status, { error: error.message });
      } else {
        console.error('yt-dlp failed:', error);
        sendJson(res, 502, { error: 'Could not download that YouTube video. Try again.' });
      }
    } finally {
      active--;
      req.off('aborted', onClose);
      res.off('close', onClose);
    }
  };
}

export const handleYouTubeRequest = createYouTubeHandler();

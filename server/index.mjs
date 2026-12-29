#!/usr/bin/env node
/**
 * Small yt-dlp helper server for Orpheus.
 *
 *   PORT=8787 HOST=127.0.0.1 YTDLP_TOKEN=secret npm run ytdlp
 *
 * Cloudflare Pages cannot run the yt-dlp and ffmpeg binaries, so production
 * points functions/api/youtube.ts at this helper with YTDLP_URL (and YTDLP_TOKEN).
 * In local development Vite mounts the same handler on /api/youtube, so running
 * this separately is optional.
 */
import http from 'node:http';
import process from 'node:process';
import { handleYouTubeRequest } from './ytdlp-http.mjs';

const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? '127.0.0.1';
if (!process.env.YTDLP_TOKEN && host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
  console.warn('Warning: YTDLP_TOKEN is not set. Anyone who can reach this server can use it.');
}

const server = http.createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0];
  if (path === '/api/youtube') {
    void handleYouTubeRequest(req, res);
    return;
  }
  if (req.method === 'GET' && (path === '/' || path === '/health')) {
    const body = JSON.stringify({ ok: true, service: 'orpheus-ytdlp' });
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'cache-control': 'no-store',
    });
    res.end(body);
    return;
  }
  const body = JSON.stringify({ error: 'Not found.' });
  res.writeHead(404, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
});

server.listen(port, host, () => {
  console.log(`Orpheus yt-dlp helper listening on http://${host}:${port}`);
  console.log('POST /api/youtube with {"url":"https://www.youtube.com/watch?v=..."}');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 3000).unref();
  });
}

import { json, requireSinger, type Env } from '../_lib/shared';

const MAX_BODY = 4096;

function helperEndpoint(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (!/\/api\/youtube$/.test(url.pathname)) {
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/api/youtube`;
  }
  url.search = '';
  url.hash = '';
  return url;
}

/**
 * Cloudflare Pages cannot run yt-dlp or ffmpeg, so this forwards the singer's
 * YouTube link to a small helper server (server/index.mjs) and streams its MP3
 * response back unchanged. Set YTDLP_URL (and YTDLP_TOKEN) in Pages secrets.
 */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const denied = requireSinger(request, env);
  if (denied) return denied;

  const configured = typeof env.YTDLP_URL === 'string' ? env.YTDLP_URL.trim() : '';
  if (!configured) {
    return json({ error: 'YouTube links are not set up on this server yet.' }, 503);
  }
  const target = helperEndpoint(configured);
  if (!target) {
    return json({ error: 'The YouTube download service address is not valid.' }, 500);
  }

  let body: string;
  try {
    body = await request.text();
  } catch {
    return json({ error: 'Could not read the request.' }, 400);
  }
  if (body.length > MAX_BODY) return json({ error: 'The request is too large.' }, 413);

  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (env.YTDLP_TOKEN) headers.authorization = `Bearer ${env.YTDLP_TOKEN}`;

  let upstream: Response;
  try {
    upstream = await fetch(target.href, { method: 'POST', headers, body, signal: request.signal });
  } catch {
    return json({ error: 'Could not reach the YouTube download service.' }, 502);
  }

  if (!upstream.ok) {
    let message = 'Could not download that YouTube video.';
    try {
      const data = (await upstream.json()) as { error?: unknown };
      if (typeof data.error === 'string' && data.error.trim()) message = data.error;
    } catch {
      // keep the generic message when the helper did not return JSON
    }
    let status = upstream.status >= 400 && upstream.status <= 599 ? upstream.status : 502;
    if (status === 401 || status === 403) {
      status = 502;
      if (message === 'Unauthorized.') message = 'The YouTube download service refused the request. Check YTDLP_TOKEN.';
    }
    return json({ error: message }, status);
  }

  const passthrough = new Headers();
  for (const name of ['content-type', 'content-length', 'content-disposition', 'cache-control', 'x-song-title']) {
    const value = upstream.headers.get(name);
    if (value) passthrough.set(name, value);
  }
  if (!passthrough.has('content-type')) passthrough.set('content-type', 'audio/mpeg');
  return new Response(upstream.body, { status: 200, headers: passthrough });
};

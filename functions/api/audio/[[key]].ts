import { json, type Env } from '../../_lib/shared';

export const onRequestGet: PagesFunction<Env> = async ({ params, env }) => {
  const parts = Array.isArray(params.key)
    ? params.key.map(String)
    : params.key
      ? [String(params.key)]
      : [];
  const joined = parts.join('/');
  const key = joined.startsWith('audio/') ? joined : `audio/${joined}`;

  if (!/^audio\/[A-Za-z0-9_-]+\.mp3$/.test(key)) {
    return json({ error: 'Not found' }, 404);
  }

  const buffer = await env.STORE.get(key, 'arrayBuffer');
  if (!buffer) return json({ error: 'Not found' }, 404);

  const headers = new Headers();
  headers.set('Content-Type', 'audio/mpeg');
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  headers.set('Content-Length', String(buffer.byteLength));
  return new Response(buffer, { status: 200, headers });
};

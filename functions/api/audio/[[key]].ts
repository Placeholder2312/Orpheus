import { json, type Env } from '../../_lib/shared';

export const onRequestGet: PagesFunction<Env> = async ({ params, env, request, waitUntil }) => {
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

  // Audio files never change under the same key, so the edge keeps them and the store is read once per location.
  const cache = typeof caches === 'undefined' ? undefined : (caches as unknown as { default?: Cache }).default;
  const cacheKey = new Request(new URL(request.url).origin + '/api/audio/' + key.slice(6), { method: 'GET' });
  try {
    const hit = await cache?.match(cacheKey);
    if (hit) return hit;
  } catch {
    // fall back to the store
  }
  const buffer = await env.STORE.get(key, 'arrayBuffer');
  if (!buffer) return json({ error: 'Not found' }, 404);

  const headers = new Headers();
  headers.set('Content-Type', 'audio/mpeg');
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  headers.set('Content-Length', String(buffer.byteLength));
  const response = new Response(buffer, { status: 200, headers });
  try {
    if (cache && buffer.byteLength < 20 * 1024 * 1024) waitUntil?.(cache.put(cacheKey, response.clone()));
  } catch {
    // caching is optional
  }
  return response;
};

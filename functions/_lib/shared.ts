export interface Env {
  STORE: KVNamespace;
  ADMIN_PASSWORD?: string;
}

export interface ApiSet {
  version: number;
  accidentals: 'sharp' | 'flat';
  songs: unknown[];
}

export function defaultSet(): ApiSet {
  return { version: 0, accidentals: 'sharp', songs: [] };
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

export const KV_LIMIT_MESSAGE =
  'Workers KV free limit reached. The free plan allows 1,000 writes per day and 1 GB of stored data; try again after the daily reset (00:00 UTC) or remove unused audio.';

export function storageWriteError(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error ?? '');
  if (/limit|quota|exceed|too many|429|maximum|capacity|write|size|storage/i.test(detail)) {
    return KV_LIMIT_MESSAGE;
  }
  return 'Could not save to storage. Please try again. If the Workers KV free limit was reached (1,000 writes per day or 1 GB total), try again after 00:00 UTC.';
}

/** Returns an error response when the request is not an authenticated admin request. */
export function requireAdmin(request: Request, env: Env): Response | null {
  const expected = env.ADMIN_PASSWORD;
  if (!expected) {
    return json({ error: 'ADMIN_PASSWORD is not configured on the server.' }, 500);
  }
  const header = request.headers.get('Authorization') ?? '';
  const prefix = 'Bearer ';
  if (!header.startsWith(prefix)) {
    return json({ error: 'Unauthorized' }, 401);
  }
  const supplied = header.slice(prefix.length);
  if (supplied.length !== expected.length) {
    return json({ error: 'Unauthorized' }, 401);
  }
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ supplied.charCodeAt(i);
  }
  if (diff !== 0) {
    return json({ error: 'Unauthorized' }, 401);
  }
  return null;
}

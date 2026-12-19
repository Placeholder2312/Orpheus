export interface Env {
  BUCKET: R2Bucket;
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

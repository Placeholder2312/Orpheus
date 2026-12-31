import { deleteSharedRecord, json, readCommunity, readCrops, storageWriteError, writeSharedRecord, type ApiSet, type Env } from '../_lib/shared';

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The start and end a song is played between. `crop: null` puts the whole song back. */
export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return json({ error: 'Not allowed.' }, 403);

  let body: { id?: unknown; crop?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  if (typeof body?.id !== 'string') return json({ error: 'Needs a song id.' }, 400);
  const c = body.crop as { start?: unknown; end?: unknown } | null | undefined;
  const crop = c && num(c.start) && num(c.end) && c.start >= 0 && c.end < 86400 && c.end - c.start >= 1 ? { start: Math.round(c.start * 100) / 100, end: Math.round(c.end * 100) / 100 } : null;
  if (c && !crop) return json({ error: 'That start and end do not work.' }, 400);

  try {
    let known = false;
    try {
      const set = JSON.parse((await env.STORE.get('set.json')) ?? 'null') as ApiSet | null;
      known = Boolean(set && [...set.songs, ...(set.later ?? [])].some((song) => (song as { id?: unknown }).id === body.id));
    } catch {
      known = false;
    }
    if (!known) known = (await readCommunity(env)).some((song) => song.id === body.id);
    if (!known) return json({ error: 'That song does not exist.' }, 404);
    await readCrops(env, true, [body.id]);
    if (crop) await writeSharedRecord(env, 'crops', body.id, crop);
    else await deleteSharedRecord(env, 'crops', body.id);
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
  return json({ crop });
};

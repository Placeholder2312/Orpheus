import { deleteSharedRecord, json, MAX_MARKERS, readCommunity, readMarkers, storageWriteError, writeSharedRecord, type ApiSet, type Env } from '../_lib/shared';

/** Markers are placed on the song page by anyone, like chords. The list sent replaces the song's markers. */
export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return json({ error: 'Not allowed.' }, 403);

  let body: { id?: unknown; markers?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  if (typeof body?.id !== 'string' || !Array.isArray(body.markers)) return json({ error: 'Needs a song id and markers.' }, 400);
  const times = (body.markers as { t?: unknown }[])
    .map((m) => m?.t)
    .filter((t): t is number => typeof t === 'number' && Number.isFinite(t) && t >= 0 && t < 86400)
    .map((t) => Math.round(t * 10) / 10);
  const markers = [...new Set(times)].sort((a, b) => a - b).slice(0, MAX_MARKERS).map((t) => ({ t }));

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
    await readMarkers(env, true, [body.id]);
    if (markers.length) await writeSharedRecord(env, 'markers', body.id, markers);
    else await deleteSharedRecord(env, 'markers', body.id);
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
  return json({ markers });
};

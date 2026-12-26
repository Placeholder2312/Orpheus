import { CHORDS_KEY, json, MAX_LYRICS, readChords, readCommunity, storageWriteError, type ApiSet, type Env } from '../_lib/shared';

/** Chords are typed on the song page. No password, like lyrics. An empty text removes them. */
export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return json({ error: 'Not allowed.' }, 403);

  let body: { id?: unknown; text?: unknown; tonic?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  if (typeof body?.id !== 'string' || typeof body.text !== 'string') return json({ error: 'Needs a song id and chords.' }, 400);
  const text = body.text.replace(/\r\n?/g, '\n');
  if (text.length > MAX_LYRICS) return json({ error: `Chords are too long (${MAX_LYRICS.toLocaleString('en-US')} characters max).` }, 413);
  const tonic = typeof body.tonic === 'number' && Number.isInteger(body.tonic) && body.tonic >= 0 && body.tonic < 12 ? body.tonic : null;

  let known = false;
  try {
    const set = JSON.parse((await env.STORE.get('set.json')) ?? 'null') as ApiSet | null;
    known = Boolean(set && [...set.songs, ...(set.later ?? [])].some((song) => (song as { id?: unknown }).id === body.id));
  } catch {
    known = false;
  }
  if (!known) known = (await readCommunity(env)).some((song) => song.id === body.id);
  if (!known) return json({ error: 'That song does not exist.' }, 404);

  const sheets = await readChords(env);
  if (text.trim()) sheets[body.id] = { text, tonic };
  else delete sheets[body.id];
  try {
    await env.STORE.put(CHORDS_KEY, JSON.stringify(sheets));
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
  return json({ text, tonic });
};

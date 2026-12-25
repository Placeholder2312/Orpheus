import { json, MAX_LYRICS, readCommunity, readLyricsOverrides, storageWriteError, LYRICS_KEY, type ApiSet, type Env } from '../_lib/shared';

/** Singers edit lyrics from the song page. No password: the lyrics are shared by everyone who has the app. */
export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  // Only the app itself may write: reject other sites posting here.
  const origin = request.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) {
    return json({ error: 'Not allowed.' }, 403);
  }

  let body: { id?: unknown; text?: unknown };
  try {
    body = (await request.json()) as { id?: unknown; text?: unknown };
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  if (typeof body.id !== 'string' || typeof body.text !== 'string') {
    return json({ error: 'Needs a song id and lyrics text.' }, 400);
  }
  const text = body.text.replace(/\r\n?/g, '\n');
  if (text.length > MAX_LYRICS) {
    return json({ error: `Lyrics are too long (${MAX_LYRICS.toLocaleString('en-US')} characters max).` }, 413);
  }

  const raw = await env.STORE.get('set.json');
  let known = false;
  try {
    const set = raw ? (JSON.parse(raw) as ApiSet) : null;
    known = Boolean(set && Array.isArray(set.songs) && [...set.songs, ...(set.later ?? [])].some((song) => (song as { id?: unknown }).id === body.id));
  } catch {
    known = false;
  }
  if (!known) known = (await readCommunity(env)).some((song) => song.id === body.id);
  if (!known) return json({ error: 'That song does not exist.' }, 404);

  const overrides = await readLyricsOverrides(env);
  overrides[body.id] = { text, updated: Date.now() };
  try {
    await env.STORE.put(LYRICS_KEY, JSON.stringify(overrides));
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
  return json({ text });
};

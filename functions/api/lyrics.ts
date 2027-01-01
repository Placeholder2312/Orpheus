import { isKnownSongId, json, MAX_LYRICS, readLyricsOverrides, storageWriteError, writeSharedRecord, type Env } from '../_lib/shared';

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

  try {
    if (!(await isKnownSongId(env, body.id))) return json({ error: 'That song does not exist.' }, 404);
    await readLyricsOverrides(env, true, [body.id]);
    await writeSharedRecord(env, 'lyrics', body.id, { text, updated: Date.now() });
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
  return json({ text });
};

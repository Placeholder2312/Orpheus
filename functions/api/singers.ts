import { isKnownSongId, json, readSingerOverrides, storageWriteError, writeSharedRecord, type Env } from '../_lib/shared';

/** Singers change who sings a song from the song page. No password, the same as lyrics. */
export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return json({ error: 'Not allowed.' }, 403);

  let body: { id?: unknown; singers?: unknown };
  try {
    body = (await request.json()) as { id?: unknown; singers?: unknown };
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  const { id, singers } = body ?? {};
  if (typeof id !== 'string' || !Array.isArray(singers) || !singers.every((name) => typeof name === 'string')) {
    return json({ error: 'Needs a song id and a list of singers.' }, 400);
  }
  const names = (singers as string[]).map((name) => name.trim()).filter(Boolean);
  if (names.length > 12 || names.some((name) => name.length > 60)) return json({ error: 'Too many or too long names.' }, 413);

  try {
    if (!(await isKnownSongId(env, id))) return json({ error: 'That song does not exist.' }, 404);
    await readSingerOverrides(env, true, [id]);
    await writeSharedRecord(env, 'singers', id, names);
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
  return json({ singers: names });
};

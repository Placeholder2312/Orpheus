import { deleteSharedRecord, json, readCommunity, readLyricsOverrides, requireAdmin, storageWriteError, type Env } from '../../_lib/shared';

/** Admin removes a song that singers added, and frees its audio. */
export const onRequestDelete: PagesFunction<Env> = async ({ request, env }) => {
  const denied = requireAdmin(request, env);
  if (denied) return denied;
  const id = new URL(request.url).searchParams.get('id') ?? '';
  try {
    const songs = await readCommunity(env);
    const song = songs.find((item) => item.id === id);
    if (!song) return json({ error: 'That song does not exist.' }, 404);
    const overrides = await readLyricsOverrides(env, true, [id]);
    for (const key of [song.instrumental, song.vocals]) if (key) await env.STORE.delete(key);
    if (overrides[id]) await deleteSharedRecord(env, 'lyrics', id);
    await deleteSharedRecord(env, 'community', id);
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
  return json({ ok: true });
};

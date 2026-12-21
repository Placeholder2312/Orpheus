import { COMMUNITY_KEY, LYRICS_KEY, json, readCommunity, readLyricsOverrides, requireAdmin, storageWriteError, type Env } from '../../_lib/shared';

/** Admin removes a song that singers added, and frees its audio. */
export const onRequestDelete: PagesFunction<Env> = async ({ request, env }) => {
  const denied = requireAdmin(request, env);
  if (denied) return denied;
  const id = new URL(request.url).searchParams.get('id') ?? '';
  const songs = await readCommunity(env);
  const song = songs.find((item) => item.id === id);
  if (!song) return json({ error: 'That song does not exist.' }, 404);
  try {
    await env.STORE.put(COMMUNITY_KEY, JSON.stringify(songs.filter((item) => item.id !== id)));
    for (const key of [song.instrumental, song.vocals]) if (key) await env.STORE.delete(key);
    const overrides = await readLyricsOverrides(env);
    if (overrides[id]) {
      delete overrides[id];
      await env.STORE.put(LYRICS_KEY, JSON.stringify(overrides));
    }
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
  return json({ ok: true });
};

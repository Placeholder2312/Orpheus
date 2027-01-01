import { usedAudio } from '../../_lib/bin';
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
    if (overrides[id]) await deleteSharedRecord(env, 'lyrics', id);
    await deleteSharedRecord(env, 'community', id);
    // Audio goes only when nothing else plays it: another singer's song, the set, Later, a Mashup or a reference song.
    // If that cannot be checked, the files are kept rather than risk breaking another song.
    const used = await usedAudio(env).catch(() => null);
    if (used) for (const key of new Set([song.instrumental, song.vocals])) if (key && !used.has(key)) await env.STORE.delete(key);
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
  return json({ ok: true });
};

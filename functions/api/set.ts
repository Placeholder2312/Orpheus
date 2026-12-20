import { defaultSet, json, normalizeA4, readLyricsOverrides, type ApiSet, type Env } from '../_lib/shared';

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  const raw = await env.STORE.get('set.json');
  if (!raw) return json(defaultSet());
  try {
    const parsed = JSON.parse(raw) as ApiSet;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.songs)) {
      return json(defaultSet());
    }
    // Lyrics that singers edited on the song page replace the dashboard's copy until the dashboard changes it.
    const overrides = await readLyricsOverrides(env);
    const songs = parsed.songs.map((song) => {
      const id = (song as { id?: unknown }).id;
      const override = typeof id === 'string' ? overrides[id] : undefined;
      return override ? { ...(song as object), lyrics: override.text } : song;
    });
    return json({ ...parsed, songs, a4: normalizeA4(parsed.a4) });
  } catch {
    return json(defaultSet());
  }
};

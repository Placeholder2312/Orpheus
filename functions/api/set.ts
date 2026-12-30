import { defaultSet, json, normalizeA4, readChords, readMarkers, readAnalysis, readCrops, readCommunity, readLyricsOverrides, readSingerOverrides, readMedleys, type ApiSet, type Env } from '../_lib/shared';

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
    const singers = await readSingerOverrides(env);
    const withWords = (song: unknown) => {
      const id = (song as { id?: unknown }).id;
      const override = typeof id === 'string' ? overrides[id] : undefined;
      const names = typeof id === 'string' ? singers[id] : undefined;
      return { ...(song as object), ...(override ? { lyrics: override.text } : {}), ...(names ? { singers: names } : {}) };
    };
    const songs = parsed.songs.map(withWords);
    const later = (parsed.later ?? []).map(withWords);
    const community = (await readCommunity(env)).map(withWords);
    const medleys = await readMedleys(env);
    const chords = await readChords(env);
    const markers = await readMarkers(env);
    const analysis = await readAnalysis(env);
    const crops = await readCrops(env);
    return json({ ...parsed, chords, markers, analysis, crops, songs, later, community, medleys, a4: normalizeA4(parsed.a4) });
  } catch {
    return json(defaultSet());
  }
};

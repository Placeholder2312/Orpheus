import { defaultSet, json, normalizeA4, readChords, readMarkers, readAnalysis, readCrops, readCommunity, readLyricsOverrides, readSingerOverrides, readMedleys, readStoredJson, type ApiSet, type Env } from '../_lib/shared';

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  try {
    const stored = await readStoredJson(env, 'set.json', { strict: true });
    if (stored === undefined) return json(defaultSet());
    const parsed = stored as ApiSet;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.songs)) {
      throw new Error('Stored set has an invalid shape.');
    }
    // Lyrics that singers edited on the song page replace the dashboard's copy until the dashboard changes it.
    const overrides = await readLyricsOverrides(env, true);
    const singers = await readSingerOverrides(env, true);
    const withWords = (song: unknown) => {
      const id = (song as { id?: unknown }).id;
      const override = typeof id === 'string' ? overrides[id] : undefined;
      const names = typeof id === 'string' ? singers[id] : undefined;
      return { ...(song as object), ...(override ? { lyrics: override.text } : {}), ...(names ? { singers: names } : {}) };
    };
    const songs = parsed.songs.map(withWords);
    const later = (parsed.later ?? []).map(withWords);
    const community = (await readCommunity(env, true)).map(withWords);
    const medleys = await readMedleys(env, true);
    const chords = await readChords(env, true);
    const markers = await readMarkers(env, true);
    const analysis = await readAnalysis(env, true);
    const crops = await readCrops(env, true);
    return json({ ...parsed, chords, markers, analysis, crops, songs, later, community, medleys, a4: normalizeA4(parsed.a4) });
  } catch {
    return json({ error: 'Stored set data is unavailable or invalid.' }, 503);
  }
};

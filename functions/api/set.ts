import { defaultSet, json, normalizeA4, readChords, readMarkers, readAnalysis, readCrops, readCommunity, readLyricsOverrides, readSingerOverrides, readMedleys, readReferences, readStoredJson, type ApiSet, type Env } from '../_lib/shared';

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  try {
    const stored = await readStoredJson(env, 'set.json', { strict: true });
    if (stored === undefined) return json(defaultSet());
    const parsed = stored as ApiSet;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.songs)) {
      throw new Error('Stored set has an invalid shape.');
    }
    const laterSongs = (parsed.later ?? []) as unknown[];
    const community = await readCommunity(env, true);
    const references = await readReferences(env, true);
    const ids = [...new Set([...parsed.songs, ...laterSongs, ...community, ...references]
      .map((song) => (song as { id?: unknown }).id)
      .filter((id): id is string => typeof id === 'string'))];
    // Lyrics that singers edited on the song page replace the dashboard's copy until the dashboard changes it.
    const overrides = await readLyricsOverrides(env, true, ids);
    const singers = await readSingerOverrides(env, true, ids);
    const withWords = (song: unknown) => {
      const id = (song as { id?: unknown }).id;
      const override = typeof id === 'string' ? overrides[id] : undefined;
      const names = typeof id === 'string' ? singers[id] : undefined;
      return { ...(song as object), ...(override ? { lyrics: override.text } : {}), ...(names ? { singers: names } : {}) };
    };
    const songs = parsed.songs.map(withWords);
    const later = laterSongs.map(withWords);
    const wordsCommunity = community.map(withWords);
    const medleys = await readMedleys(env, true);
    const chords = await readChords(env, true, ids);
    const markers = await readMarkers(env, true, ids);
    // a Mashup has its own results, under its songs' ids joined with "+"
    const mashups: string[] = [];
    let chain: string[] = [];
    for (const song of parsed.songs as { id?: string; transition?: boolean }[]) {
      chain.push(song.id ?? '');
      if (song.transition) continue;
      if (chain.length > 1) mashups.push(chain.join('+'));
      chain = [];
    }
    const analysis = await readAnalysis(env, true, [...ids, ...mashups]);
    const crops = await readCrops(env, true, ids);
    return json({ ...parsed, chords, markers, analysis, crops, songs, later, community: wordsCommunity, medleys, a4: normalizeA4(parsed.a4) });
  } catch {
    return json({ error: 'Stored set data is unavailable or invalid.' }, 503);
  }
};

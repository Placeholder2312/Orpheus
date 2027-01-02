import { defaultSet, json, normalizeA4, readChords, readMarkers, readAnalysis, readCrops, readCommunity, readLyricsOverrides, readSingerOverrides, readMedleys, readReferences, readSharedRecordKeySnapshot, readStoredJson, type ApiSet, type Env } from '../_lib/shared';

const BACKGROUND_SET_CACHE_TTL_SECONDS = 10;
type SetResponseCache = { match(request: Request): Promise<Response | undefined>; put(request: Request, response: Response): Promise<void> };
let backgroundSetBuild: Promise<Response> | null = null;

async function buildSetResponse(env: Env): Promise<Response> {
  try {
    const stored = await readStoredJson(env, 'set.json', { strict: true });
    if (stored === undefined) return json(defaultSet());
    const parsed = stored as ApiSet;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.songs)) {
      throw new Error('Stored set has an invalid shape.');
    }
    const laterSongs = (parsed.later ?? []) as unknown[];
    const references = await readReferences(env, true);
    const recordKeys = await readSharedRecordKeySnapshot(env);
    const community = await readCommunity(env, true, recordKeys);
    const ids = [...new Set([...parsed.songs, ...laterSongs, ...community, ...references]
      .map((song) => (song as { id?: unknown }).id)
      .filter((id): id is string => typeof id === 'string'))];
    // Lyrics that singers edited on the song page replace the dashboard's copy until the dashboard changes it.
    const overrides = await readLyricsOverrides(env, true, ids, recordKeys);
    const singers = await readSingerOverrides(env, true, ids, recordKeys);
    const withWords = (song: unknown) => {
      const id = (song as { id?: unknown }).id;
      const override = typeof id === 'string' ? overrides[id] : undefined;
      const names = typeof id === 'string' ? singers[id] : undefined;
      return { ...(song as object), ...(override ? { lyrics: override.text } : {}), ...(names ? { singers: names } : {}) };
    };
    const songs = parsed.songs.map(withWords);
    const later = laterSongs.map(withWords);
    const wordsCommunity = community.map(withWords);
    const medleys = await readMedleys(env, true, undefined, recordKeys);
    const chords = await readChords(env, true, ids, recordKeys);
    const markers = await readMarkers(env, true, ids, recordKeys);
    // a Mashup has its own results, under its songs' ids joined with "+"
    const mashups: string[] = [];
    let chain: string[] = [];
    for (const song of parsed.songs as { id?: string; transition?: boolean }[]) {
      chain.push(song.id ?? '');
      if (song.transition) continue;
      if (chain.length > 1) mashups.push(chain.join('+'));
      chain = [];
    }
    const analysis = await readAnalysis(env, true, [...ids, ...mashups], recordKeys);
    const crops = await readCrops(env, true, ids, recordKeys);
    return json({ ...parsed, chords, markers, analysis, crops, songs, later, community: wordsCommunity, medleys, a4: normalizeA4(parsed.a4) });
  } catch {
    return json({ error: 'Stored set data is unavailable or invalid.' }, 503);
  }
}

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  if (new URL(request.url).searchParams.get('background') !== '1') return buildSetResponse(env);

  const cache = typeof caches === 'undefined'
    ? undefined
    : (caches as unknown as { default?: SetResponseCache }).default;
  const cacheKey = new Request(new URL('/api/set?background=1', request.url), { method: 'GET' });
  if (cache) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) {
        const headers = new Headers(cached.headers);
        headers.set('Cache-Control', 'no-store');
        return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers });
      }
    } catch {
      // Cache failures fall back to a normal KV-backed response.
    }
  }

  if (!backgroundSetBuild) {
    backgroundSetBuild = buildSetResponse(env).then(async (response) => {
      if (cache && response.ok) {
        try {
          const headers = new Headers(response.headers);
          headers.set('Cache-Control', `public, max-age=${BACKGROUND_SET_CACHE_TTL_SECONDS}`);
          await cache.put(cacheKey, new Response(response.clone().body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          }));
        } catch {
          // The API remains correct when the per-datacenter cache is unavailable.
        }
      }
      return response;
    }).finally(() => {
      backgroundSetBuild = null;
    });
  }
  return (await backgroundSetBuild).clone();
};

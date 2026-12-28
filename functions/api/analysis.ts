import { ANALYSIS_KEY, json, readAnalysis, readCommunity, storageWriteError, type ApiSet, type Env } from '../_lib/shared';

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The beat and heard chords of a song, shared so each song is only worked out once. */
export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return json({ error: 'Not allowed.' }, 403);

  let body: { id?: unknown; grid?: unknown; heard?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  if (typeof body?.id !== 'string') return json({ error: 'Needs a song id.' }, 400);

  const entry: { grid?: unknown; heard?: { seconds: number; heard: [number, string][] } } = {};
  const g = body.grid as { bpm?: unknown; start?: unknown; bars?: unknown; meter?: unknown } | null | undefined;
  if (g && num(g.bpm) && num(g.start) && (g.bars === undefined || (Array.isArray(g.bars) && g.bars.length <= 1500 && g.bars.every(num)))) {
    entry.grid = { bpm: g.bpm, start: g.start, ...(g.bars ? { bars: g.bars } : {}), ...(num(g.meter) ? { meter: g.meter } : {}) };
  }
  const h = body.heard as { seconds?: unknown; heard?: unknown } | null | undefined;
  if (h && num(h.seconds) && Array.isArray(h.heard) && h.heard.length <= 6000 && h.heard.every((p) => Array.isArray(p) && num(p[0]) && typeof p[1] === 'string' && p[1].length <= 8)) {
    entry.heard = { seconds: h.seconds, heard: h.heard as [number, string][] };
  }
  if (!entry.grid && !entry.heard) return json({ error: 'Nothing to save.' }, 400);

  let known = false;
  try {
    const set = JSON.parse((await env.STORE.get('set.json')) ?? 'null') as ApiSet | null;
    known = Boolean(set && [...set.songs, ...(set.later ?? [])].some((song) => (song as { id?: unknown }).id === body.id));
  } catch {
    known = false;
  }
  if (!known) known = (await readCommunity(env)).some((song) => song.id === body.id);
  if (!known) return json({ error: 'That song does not exist.' }, 404);

  const all = await readAnalysis(env);
  all[body.id] = entry;
  try {
    await env.STORE.put(ANALYSIS_KEY, JSON.stringify(all));
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
  return json({ ok: true });
};

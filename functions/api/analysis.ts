import { json, readAnalysis, readCommunity, storageWriteError, writeSharedRecord, type ApiSet, type Env } from '../_lib/shared';

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

type Entry = { grid?: unknown; heard?: { seconds: number; heard: [number, string][] } };

/** Keeps only a well-formed beat and well-formed heard chords. */
function clean(grid: unknown, heard: unknown): Entry {
  const entry: Entry = {};
  const g = grid as { bpm?: unknown; start?: unknown; bars?: unknown; meter?: unknown; model?: unknown; by?: unknown } | null | undefined;
  if (g && num(g.bpm) && num(g.start) && (g.bars === undefined || (Array.isArray(g.bars) && g.bars.length <= 1500 && g.bars.every(num)))) {
    entry.grid = { bpm: g.bpm, start: g.start, ...(g.bars ? { bars: g.bars } : {}), ...(num(g.meter) ? { meter: g.meter } : {}), ...(num(g.model) ? { model: g.model } : {}), ...(g.by === 'hand' ? { by: 'hand' } : {}) };
  }
  const h = heard as { seconds?: unknown; heard?: unknown } | null | undefined;
  if (h && num(h.seconds) && Array.isArray(h.heard) && h.heard.length <= 6000 && h.heard.every((p) => Array.isArray(p) && num(p[0]) && typeof p[1] === 'string' && p[1].length <= 8)) {
    entry.heard = { seconds: h.seconds, heard: h.heard as [number, string][] };
  }
  return entry;
}

/** The beat and heard chords of a song, shared so each song is only worked out once. */
export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return json({ error: 'Not allowed.' }, 403);

  let body: { id?: unknown; grid?: unknown; heard?: unknown; items?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  // Admin's "Process songs" sends a list; it adds to what a song already has instead of replacing it.
  const batch = Array.isArray(body?.items);
  const items = (batch ? (body.items as unknown[]).slice(0, 500) : [body]) as { id?: unknown; grid?: unknown; heard?: unknown }[];
  if (!items.length || items.some((item) => typeof item?.id !== 'string')) return json({ error: 'Needs a song id.' }, 400);

  const entries: [string, Entry][] = [];
  for (const item of items) {
    const entry = clean(item.grid, item.heard);
    if (!entry.grid && !entry.heard) return json({ error: 'Nothing to save.' }, 400);
    entries.push([item.id as string, entry]);
  }

  try {
    const known = new Set<unknown>();
    try {
      const set = JSON.parse((await env.STORE.get('set.json')) ?? 'null') as ApiSet | null;
      for (const song of [...(set?.songs ?? []), ...(set?.later ?? [])]) known.add((song as { id?: unknown }).id);
    } catch {
      // only community songs can be checked
    }
    if (entries.some(([id]) => !known.has(id))) for (const song of await readCommunity(env)) known.add(song.id);
    // a Mashup's id is its songs' ids joined with "+"
    const exists = (id: string): boolean => known.has(id) || (id.includes('+') && id.split('+').every((part) => known.has(part)));
    if (entries.some(([id]) => !exists(id))) return json({ error: 'That song does not exist.' }, 404);

    const all = await readAnalysis(env, true, entries.map(([id]) => id));
    for (const [id, entry] of entries) {
      const value = (batch ? { ...all[id], ...entry } : entry) as (typeof all)[string];
      await writeSharedRecord(env, 'analysis', id, value);
    }
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
  return json({ ok: true });
};

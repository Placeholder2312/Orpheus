import { ANALYSIS_KEY, json, readCommunity, storageWriteError, type ApiSet, type Env } from '../_lib/shared';
import { analysisKey, cleanAnalysisEntry, mergeAnalysisEntry, type AnalysisEntry } from '../../src/analysisSchema';

type Item = { id?: unknown; grid?: unknown; heard?: unknown };

async function readKey(env: Env, id: string, field: 'grid' | 'heard'): Promise<AnalysisEntry> {
  const raw = await env.STORE.get(analysisKey(id, field));
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    return field === 'grid' ? cleanAnalysisEntry({ grid: value }) : cleanAnalysisEntry({ heard: value });
  } catch {
    return {};
  }
}

async function readLegacy(env: Env): Promise<Record<string, AnalysisEntry>> {
  const out: Record<string, AnalysisEntry> = {};
  try {
    const parsed = JSON.parse((await env.STORE.get(ANALYSIS_KEY)) ?? '{}') as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      const entry = cleanAnalysisEntry(value);
      if (entry.grid || entry.heard) out[id] = entry;
    }
  } catch {
    // legacy data is optional
  }
  return out;
}

/** The beat and heard chords of a song, shared so each song is only worked out once. */
export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  const origin = request.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return json({ error: 'Not allowed.' }, 403);

  let body: Item & { items?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  // Admin's "Process songs" sends a list; old clients may send one item.
  const batch = Array.isArray(body?.items);
  const items = (batch ? (body.items as unknown[]).slice(0, 500) : [body]) as Item[];
  if (!items.length || items.some((item) => typeof item?.id !== 'string')) return json({ error: 'Needs a song id.' }, 400);

  const entries: [string, AnalysisEntry][] = [];
  for (const item of items) {
    const entry = cleanAnalysisEntry(item);
    if (!entry.grid && !entry.heard) return json({ error: 'Nothing to save.' }, 400);
    entries.push([item.id as string, entry]);
  }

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

  const legacy = await readLegacy(env);
  const writes: Promise<void>[] = [];
  for (const [id, incoming] of entries) {
    // Grid and heard chords have separate keys: a chord pass and a beat pass cannot lose each other's work.
    const [keyedGrid, keyedHeard] = await Promise.all([readKey(env, id, 'grid'), readKey(env, id, 'heard')]);
    const keyed = mergeAnalysisEntry(keyedGrid, keyedHeard);
    const current = mergeAnalysisEntry(legacy[id], keyed);
    const merged = mergeAnalysisEntry(current, incoming);
    if (incoming.grid && merged.grid === incoming.grid && JSON.stringify(merged.grid) !== JSON.stringify(current.grid)) {
      writes.push(env.STORE.put(analysisKey(id, 'grid'), JSON.stringify(merged.grid)));
    }
    if (incoming.heard && merged.heard === incoming.heard && JSON.stringify(merged.heard) !== JSON.stringify(current.heard)) {
      writes.push(env.STORE.put(analysisKey(id, 'heard'), JSON.stringify(merged.heard)));
    }
  }
  try {
    await Promise.all(writes);
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
  return json({ ok: true });
};

import { ANALYSIS_PREFIX, analysisKey, cleanAnalysisEntry, mergeAnalysisEntry, parseAnalysisKey, type AnalysisEntry, type AnalysisMap } from '../../src/analysisSchema';
import { parseReferences } from '../../src/referenceModel';
import type { ReferenceSong } from '../../src/types';

export interface Env {
  STORE: KVNamespace;
  ADMIN_PASSWORD?: string;
  /** Base URL of the yt-dlp helper server (or its full /api/youtube endpoint). */
  YTDLP_URL?: string;
  /** Optional shared secret sent to the yt-dlp helper as a Bearer token. */
  YTDLP_TOKEN?: string;
}

export interface ApiSet {
  version: number;
  accidentals: 'sharp' | 'flat';
  a4: number;
  songs: unknown[];
  later?: unknown[];
}

export const DEFAULT_A4 = 440;
export const MIN_A4 = 400;
export const MAX_A4 = 470;

export function normalizeA4(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= MIN_A4 && value <= MAX_A4
    ? value
    : DEFAULT_A4;
}

export function defaultSet(): ApiSet {
  return { version: 0, accidentals: 'sharp', a4: DEFAULT_A4, songs: [] };
}

export class StorageReadError extends Error {
  constructor(key: string) {
    super(`Stored data for ${key} is unavailable or invalid.`);
    this.name = 'StorageReadError';
  }
}

/** Reads one JSON document, keeping a missing key distinct from an unreadable document. */
export async function readStoredJson(
  env: Env,
  key: string,
  options: { strict?: boolean; throwOnReadFailure?: boolean } = {},
): Promise<unknown | undefined> {
  const strict = options.strict === true;
  let raw: string | null;
  try {
    raw = await env.STORE.get(key);
  } catch {
    if (strict || options.throwOnReadFailure) throw new StorageReadError(key);
    return undefined;
  }
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    if (strict) throw new StorageReadError(key);
    return undefined;
  }
}

function isStoredObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireStoredShape(key: string, strict: boolean): void {
  if (strict) throw new StorageReadError(key);
}

const SHARED_RECORD_PREFIX = 'shared/v1';

function sharedRecordPrefix(collection: string): string {
  return `${SHARED_RECORD_PREFIX}/${collection}/`;
}

export function sharedRecordKey(collection: string, id: string): string {
  // encodeURIComponent leaves these as they are; restore only accepts letters, digits and . _ % / - in a key name
  const encoded = encodeURIComponent(id).replace(/[.!'()*~]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
  return `${sharedRecordPrefix(collection)}${encoded}`;
}

/** PUTs can be retried with the same body; different ids never share a write key, and same-id writes are last-write-wins. */
export async function writeSharedRecord(env: Env, collection: string, id: string, value: unknown): Promise<void> {
  await env.STORE.put(sharedRecordKey(collection, id), JSON.stringify({ value }));
}

export async function deleteSharedRecord(env: Env, collection: string, id: string): Promise<void> {
  // Keep a tombstone so a legacy aggregate cannot make a deleted record reappear.
  await env.STORE.put(sharedRecordKey(collection, id), JSON.stringify({ deleted: true }));
}

/** Reads many keys at once: up to 100 per request to storage, falling back to one read each where that is not offered. */
export async function getMany(env: Env, names: readonly string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (let i = 0; i < names.length; i += 100) {
    const chunk = names.slice(i, i + 100);
    let bulk: unknown = null;
    try {
      bulk = await (env.STORE as unknown as { get(keys: string[]): Promise<unknown> }).get(chunk);
    } catch {
      bulk = null;
    }
    if (bulk instanceof Map) {
      for (const name of chunk) out.set(name, (bulk.get(name) as string | null | undefined) ?? null);
    } else {
      await Promise.all(chunk.map(async (name) => out.set(name, await env.STORE.get(name))));
    }
  }
  return out;
}

type StoredRecord<T> = { value: T } | { deleted: true };

export interface SharedRecordKeySnapshot {
  readonly shared: ReadonlySet<string>;
  readonly analysis: ReadonlySet<string>;
}

async function listKeyNames(env: Env, prefix: string): Promise<Set<string>> {
  const names = new Set<string>();
  let cursor: string | undefined;
  try {
    do {
      const page = await env.STORE.list({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) });
      for (const key of page.keys) {
        if (typeof key.name === 'string' && key.name.startsWith(prefix)) names.add(key.name);
      }
      if (page.list_complete) break;
      if (!page.cursor || page.cursor === cursor) throw new StorageReadError(prefix);
      cursor = page.cursor;
    } while (cursor);
  } catch (error) {
    throw error instanceof StorageReadError ? error : new StorageReadError(prefix);
  }
  return names;
}

/**
 * One request-local inventory of optional record keys. Listing key names first lets the set endpoint
 * fetch only records that exist, instead of billing a KV read for every absent song/field combination.
 */
export async function readSharedRecordKeySnapshot(env: Env): Promise<SharedRecordKeySnapshot> {
  const [shared, analysis] = await Promise.all([
    listKeyNames(env, `${SHARED_RECORD_PREFIX}/`),
    listKeyNames(env, ANALYSIS_PREFIX),
  ]);
  return { shared, analysis };
}

async function readSharedRecords<T>(
  env: Env,
  collection: string,
  strict: boolean,
  onlyIds?: readonly string[],
  snapshot?: SharedRecordKeySnapshot,
): Promise<Record<string, StoredRecord<T>>> {
  const prefix = sharedRecordPrefix(collection);
  const records: Record<string, StoredRecord<T>> = {};
  let cursor: string | undefined;
  const readOne = async (name: string, id: string, known?: string | null): Promise<[string, StoredRecord<T>] | null> => {
    const raw = known !== undefined ? known : await env.STORE.get(name);
    if (raw === null) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      if (strict) throw new StorageReadError(name);
      return null;
    }
    if (isStoredObject(parsed) && parsed.deleted === true) return [id, { deleted: true }];
    if (isStoredObject(parsed) && Object.hasOwn(parsed, 'value')) return [id, { value: parsed.value as T }];
    if (strict) throw new StorageReadError(name);
    return null;
  };
  if (snapshot) {
    try {
      const entries: { name: string; id: string }[] = [];
      if (onlyIds) {
        for (const id of new Set(onlyIds)) {
          const name = sharedRecordKey(collection, id);
          if (snapshot.shared.has(name)) entries.push({ name, id });
        }
      } else {
        for (const name of snapshot.shared) {
          if (!name.startsWith(prefix)) continue;
          let id: string;
          try {
            id = decodeURIComponent(name.slice(prefix.length));
          } catch {
            if (strict) throw new StorageReadError(name);
            continue;
          }
          entries.push({ name, id });
        }
      }
      const raws = await getMany(env, entries.map(({ name }) => name));
      const found = await Promise.all(entries.map(({ name, id }) => readOne(name, id, raws.get(name) ?? null)));
      for (const item of found) if (item) records[item[0]] = item[1];
    } catch (error) {
      if (strict) throw error instanceof StorageReadError ? error : new StorageReadError(prefix);
    }
    return records;
  }
  try {
    if (onlyIds) {
      const ids = [...new Set(onlyIds)];
      const raws = await getMany(env, ids.map((id) => sharedRecordKey(collection, id)));
      const found = await Promise.all(ids.map((id) => readOne(sharedRecordKey(collection, id), id, raws.get(sharedRecordKey(collection, id)) ?? null)));
      for (const item of found) if (item) records[item[0]] = item[1];
      return records;
    }
    do {
      const page = await env.STORE.list({ prefix, limit: 100, ...(cursor ? { cursor } : {}) });
      const found = await Promise.all(page.keys.map(async ({ name }): Promise<[string, StoredRecord<T>] | null> => {
        let id: string;
        try {
          id = decodeURIComponent(name.slice(prefix.length));
        } catch {
          if (strict) throw new StorageReadError(name);
          return null;
        }
        return readOne(name, id);
      }));
      for (const item of found) {
        if (item) records[item[0]] = item[1];
      }
      if (page.list_complete) break;
      if (!page.cursor || page.cursor === cursor) throw new StorageReadError(prefix);
      cursor = page.cursor;
    } while (cursor);
  } catch (error) {
    if (strict) throw error instanceof StorageReadError ? error : new StorageReadError(prefix);
  }
  return records;
}

function applySharedRecords<T>(base: Record<string, T>, records: Record<string, StoredRecord<T>>): Record<string, T> {
  for (const [id, record] of Object.entries(records)) {
    if ('deleted' in record) delete base[id];
    else base[id] = record.value;
  }
  return base;
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

export const KV_LIMIT_MESSAGE =
  'Workers KV free limit reached. The free plan allows 1,000 writes per day and 1 GB of stored data; try again after the daily reset (00:00 UTC) or remove unused audio.';

export function storageWriteError(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error ?? '');
  if (/limit|quota|exceed|too many|429|maximum|capacity|write|size|storage/i.test(detail)) {
    return KV_LIMIT_MESSAGE;
  }
  return 'Could not save to storage. Please try again. If the Workers KV free limit was reached (1,000 writes per day or 1 GB total), try again after 00:00 UTC.';
}

/** Returns an error response when the request is not an authenticated admin request. */
export function requireAdmin(request: Request, env: Env): Response | null {
  const expected = env.ADMIN_PASSWORD;
  if (!expected) {
    return json({ error: 'ADMIN_PASSWORD is not configured on the server.' }, 500);
  }
  const header = request.headers.get('Authorization') ?? '';
  const prefix = 'Bearer ';
  if (!header.startsWith(prefix)) {
    return json({ error: 'Unauthorized' }, 401);
  }
  const supplied = header.slice(prefix.length);
  if (supplied.length !== expected.length) {
    return json({ error: 'Unauthorized' }, 401);
  }
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ supplied.charCodeAt(i);
  }
  if (diff !== 0) {
    return json({ error: 'Unauthorized' }, 401);
  }
  return null;
}

/** Lyric edits made by singers on the song page, kept apart from the set so saving the set never fights them. */
export type LyricsOverrides = Record<string, { text: string; updated: number }>;

export const LYRICS_KEY = 'lyrics.json';
export const MAX_LYRICS = 20000;

export async function readLyricsOverrides(env: Env, strict = true, onlyIds?: readonly string[], snapshot?: SharedRecordKeySnapshot): Promise<LyricsOverrides> {
  const parsed = await readStoredJson(env, LYRICS_KEY, { strict, throwOnReadFailure: true });
  if (parsed !== undefined && !isStoredObject(parsed)) {
    requireStoredShape(LYRICS_KEY, strict);
    return {};
  }
  const clean: LyricsOverrides = {};
  for (const [id, value] of Object.entries(parsed ?? {})) {
    const entry = value as { text?: unknown; updated?: unknown } | null;
    if (entry && typeof entry.text === 'string') {
      clean[id] = { text: entry.text, updated: typeof entry.updated === 'number' ? entry.updated : 0 };
    }
  }
  for (const [id, record] of Object.entries(await readSharedRecords<{ text: string; updated: number }>(env, 'lyrics', strict, onlyIds, snapshot))) {
    if ('deleted' in record) delete clean[id];
    else if (record.value && typeof record.value.text === 'string') {
      clean[id] = { text: record.value.text, updated: typeof record.value.updated === 'number' ? record.value.updated : 0 };
    } else if (strict) {
      throw new StorageReadError(sharedRecordKey('lyrics', id));
    }
  }
  return clean;
}

export const REFERENCES_KEY = 'references.json';

/** Reference songs live in their own document, apart from the set. Strict reads reject a damaged document. */
export async function readReferences(env: Env, strict = true): Promise<ReferenceSong[]> {
  const parsed = await readStoredJson(env, REFERENCES_KEY, { strict, throwOnReadFailure: true });
  if (parsed === undefined) return [];
  const references = parseReferences(parsed);
  if (!references) {
    requireStoredShape(REFERENCES_KEY, strict);
    return [];
  }
  return references;
}

/** Every song id known to singers, including reference songs. A damaged reference document fails closed. */
export async function knownSongIds(env: Env): Promise<Set<string>> {
  const known = new Set<string>();
  try {
    const set = JSON.parse((await env.STORE.get('set.json')) ?? 'null') as ApiSet | null;
    for (const song of [...(set?.songs ?? []), ...(set?.later ?? [])]) {
      const id = (song as { id?: unknown } | null)?.id;
      if (typeof id === 'string' && id) known.add(id);
    }
  } catch {
    // The set document is checked by its own endpoint; the other stores still identify songs.
  }
  for (const song of await readCommunity(env)) known.add(song.id);
  for (const song of await readReferences(env)) known.add(song.id);
  return known;
}

export async function isKnownSongId(env: Env, id: string): Promise<boolean> {
  try {
    const set = JSON.parse((await env.STORE.get('set.json')) ?? 'null') as ApiSet | null;
    if (set && [...set.songs, ...(set.later ?? [])].some((song) => (song as { id?: unknown }).id === id)) return true;
  } catch {
    // fall through to community and references
  }
  if ((await readCommunity(env)).some((song) => song.id === id)) return true;
  return (await readReferences(env)).some((song) => song.id === id);
}

/** Songs singers added themselves (the second set). Kept apart from set.json so nothing fights over one file. */
export interface CommunitySong {
  id: string;
  title: string;
  singers: string[];
  tonic: number | null;
  mode: 'major' | 'minor' | null;
  instrumental: string;
  vocals: string;
  duration: number;
  lyrics: string;
  addedBy: string;
  added: number;
}

export const COMMUNITY_KEY = 'community.json';
export const MAX_COMMUNITY_SONGS = 100;
export const DAILY_UPLOAD_LIMIT = 40;
export const AUDIO_KEY = /^audio\/[a-z0-9]+-[a-f0-9]{8}\.mp3$/;

export async function readCommunity(env: Env, strict = true, snapshot?: SharedRecordKeySnapshot): Promise<CommunitySong[]> {
  const parsed = await readStoredJson(env, COMMUNITY_KEY, { strict, throwOnReadFailure: true });
  if (parsed !== undefined && !Array.isArray(parsed)) {
    requireStoredShape(COMMUNITY_KEY, strict);
    return [];
  }
  const songs = new Map<string, CommunitySong>();
  for (const value of (parsed ?? []) as unknown[]) {
    if (!isStoredObject(value) || typeof value.id !== 'string') {
      if (strict) throw new StorageReadError(COMMUNITY_KEY);
      continue;
    }
    songs.set(value.id, value as unknown as CommunitySong);
  }
  for (const [id, record] of Object.entries(await readSharedRecords<CommunitySong>(env, 'community', strict, undefined, snapshot))) {
    if ('deleted' in record) songs.delete(id);
    else if (record.value && typeof record.value.id === 'string' && record.value.id === id) songs.set(id, record.value);
    else if (strict) throw new StorageReadError(sharedRecordKey('community', id));
  }
  return [...songs.values()];
}

/** No passcode: the link is only shared with singers. Just blocks other websites from posting. */
export function requireSinger(request: Request, _env: Env): Response | null {
  const origin = request.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) return json({ error: 'Not allowed.' }, 403);
  return null;
}

/** Counts one upload against today's limit (UTC day). False when the limit is used up. */
export async function takeUploadSlot(env: Env): Promise<boolean> {
  const day = new Date().toISOString().slice(0, 10);
  let count = 0;
  try {
    const raw = await env.STORE.get('quota.json');
    const parsed = raw ? (JSON.parse(raw) as { day?: string; count?: number }) : null;
    if (parsed && parsed.day === day && typeof parsed.count === 'number') count = parsed.count;
  } catch {
    count = 0;
  }
  if (count >= DAILY_UPLOAD_LIMIT) return false;
  await env.STORE.put('quota.json', JSON.stringify({ day, count: count + 1 }));
  return true;
}

export interface StoredMedley {
  audio?: { vocals?: string; guitar?: string; track?: string; duration: number; marks: { start: number; next: number }[] };
}

export const MEDLEYS_KEY = 'medleys.json';

export async function readMedleys(env: Env, strict = true, onlyIds?: readonly string[], snapshot?: SharedRecordKeySnapshot): Promise<Record<string, StoredMedley>> {
  const parsed = await readStoredJson(env, MEDLEYS_KEY, { strict });
  if (parsed !== undefined && !isStoredObject(parsed)) {
    requireStoredShape(MEDLEYS_KEY, strict);
    return {};
  }
  const records = await readSharedRecords<StoredMedley>(env, 'medleys', strict, onlyIds, snapshot);
  for (const [id, record] of Object.entries(records)) {
    if (!('deleted' in record) && !isStoredObject(record.value)) {
      if (strict) throw new StorageReadError(sharedRecordKey('medleys', id));
      delete records[id];
    }
  }
  return applySharedRecords((parsed ?? {}) as Record<string, StoredMedley>, records);
}

/** Guitar chords typed on the song page, kept apart from the set like lyric edits. `tonic` is the key they were typed in. */
export type ChordSheets = Record<string, { text: string; tonic: number | null }>;

export const CHORDS_KEY = 'chords.json';

/** Points on a song that everyone sees: seconds from the start. */
export type Markers = Record<string, { t: number }[]>;
export const MARKERS_KEY = 'markers.json';

/** What was worked out from a song's audio (the beat and the heard chords), kept so no device has to do it again. */
export type Analysis = AnalysisMap;
/** The old single-key file is still read during migration; new results live in per-song keys. */
export const ANALYSIS_KEY = 'analysis.json';
export const ANALYSIS_KEY_PREFIX = ANALYSIS_PREFIX;

/** Where each song starts and stops, set by anyone and seen on every device. The recording is never changed. */
export type Crops = Record<string, { start: number; end: number }>;
export const CROPS_KEY = 'crops.json';

export async function readCrops(env: Env, strict = true, onlyIds?: readonly string[], snapshot?: SharedRecordKeySnapshot): Promise<Crops> {
  const parsed = await readStoredJson(env, CROPS_KEY, { strict });
  if (parsed !== undefined && !isStoredObject(parsed)) {
    requireStoredShape(CROPS_KEY, strict);
    return {};
  }
  const records = await readSharedRecords<Crops[string]>(env, 'crops', strict, onlyIds, snapshot);
  for (const [id, record] of Object.entries(records)) {
    if (!('deleted' in record) && (!isStoredObject(record.value) || typeof record.value.start !== 'number' || typeof record.value.end !== 'number')) {
      if (strict) throw new StorageReadError(sharedRecordKey('crops', id));
      delete records[id];
    }
  }
  return applySharedRecords((parsed ?? {}) as Crops, records);
}

/**
 * Beats and heard chords, oldest storage first: the single legacy file, then one record per song, then one key per song and
 * field (what is written now), merged so the better result wins. Set responses pass a key snapshot to avoid probing absent fields.
 */
export async function readAnalysis(env: Env, strict = true, onlyIds?: readonly string[], snapshot?: SharedRecordKeySnapshot): Promise<Analysis> {
  const parsed = await readStoredJson(env, ANALYSIS_KEY, { strict });
  if (parsed !== undefined && !isStoredObject(parsed)) {
    requireStoredShape(ANALYSIS_KEY, strict);
    return {};
  }
  const out: Analysis = {};
  for (const [id, value] of Object.entries(parsed ?? {})) {
    const entry = cleanAnalysisEntry(value);
    if (entry.grid || entry.heard) out[id] = entry;
  }
  const records = await readSharedRecords<Analysis[string]>(env, 'analysis', strict, onlyIds, snapshot);
  for (const [id, record] of Object.entries(records)) {
    if ('deleted' in record) delete out[id];
    else if (isStoredObject(record.value)) out[id] = cleanAnalysisEntry(record.value);
    else if (strict) throw new StorageReadError(sharedRecordKey('analysis', id));
  }

  const readField = async (name: string, known?: string | null): Promise<void> => {
    const key = parseAnalysisKey(name);
    if (!key) return;
    try {
      const raw = known !== undefined ? known : await env.STORE.get(name);
      if (raw === null) return;
      const value = JSON.parse(raw) as unknown;
      const entry = cleanAnalysisEntry(key.field === 'grid' ? { grid: value } : { heard: value });
      if (!entry.grid && !entry.heard) throw new Error('invalid');
      out[key.id] = mergeAnalysisEntry(out[key.id], entry);
    } catch {
      if (strict) throw new StorageReadError(name);
    }
  };
  if (onlyIds) {
    const names = [...new Set(onlyIds)].flatMap((id) => [analysisKey(id, 'grid'), analysisKey(id, 'heard')]);
    const existing = snapshot ? names.filter((name) => snapshot.analysis.has(name)) : names;
    const raws = await getMany(env, existing);
    await Promise.all(existing.map((name) => readField(name, raws.get(name) ?? null)));
    return out;
  }
  let cursor: string | undefined;
  do {
    const page = await env.STORE.list({ prefix: ANALYSIS_PREFIX, ...(cursor ? { cursor } : {}) });
    await Promise.all(page.keys.map((key) => readField(key.name)));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return out;
}

export type { AnalysisEntry };
export const MAX_MARKERS = 60;

export async function readMarkers(env: Env, strict = true, onlyIds?: readonly string[], snapshot?: SharedRecordKeySnapshot): Promise<Markers> {
  const parsed = await readStoredJson(env, MARKERS_KEY, { strict });
  if (parsed !== undefined && !isStoredObject(parsed)) {
    requireStoredShape(MARKERS_KEY, strict);
    return {};
  }
  const records = await readSharedRecords<Markers[string]>(env, 'markers', strict, onlyIds, snapshot);
  for (const [id, record] of Object.entries(records)) {
    if (!('deleted' in record) && (!Array.isArray(record.value) || record.value.some((item) => !item || typeof item.t !== 'number'))) {
      if (strict) throw new StorageReadError(sharedRecordKey('markers', id));
      delete records[id];
    }
  }
  return applySharedRecords((parsed ?? {}) as Markers, records);
}

export async function readChords(env: Env, strict = true, onlyIds?: readonly string[], snapshot?: SharedRecordKeySnapshot): Promise<ChordSheets> {
  const parsed = await readStoredJson(env, CHORDS_KEY, { strict });
  if (parsed !== undefined && !isStoredObject(parsed)) {
    requireStoredShape(CHORDS_KEY, strict);
    return {};
  }
  const records = await readSharedRecords<ChordSheets[string]>(env, 'chords', strict, onlyIds, snapshot);
  for (const [id, record] of Object.entries(records)) {
    if (!('deleted' in record) && (!isStoredObject(record.value) || typeof record.value.text !== 'string')) {
      if (strict) throw new StorageReadError(sharedRecordKey('chords', id));
      delete records[id];
    }
  }
  return applySharedRecords((parsed ?? {}) as ChordSheets, records);
}

/** Singer changes made on the song page, kept apart from the set like lyric edits. */
export const SINGERS_KEY = 'singers.json';

export async function readSingerOverrides(env: Env, strict = true, onlyIds?: readonly string[], snapshot?: SharedRecordKeySnapshot): Promise<Record<string, string[]>> {
  const parsed = await readStoredJson(env, SINGERS_KEY, { strict });
  if (parsed !== undefined && !isStoredObject(parsed)) {
    requireStoredShape(SINGERS_KEY, strict);
    return {};
  }
  const records = await readSharedRecords<string[]>(env, 'singers', strict, onlyIds, snapshot);
  for (const [id, record] of Object.entries(records)) {
    if (!('deleted' in record) && (!Array.isArray(record.value) || !record.value.every((name) => typeof name === 'string'))) {
      if (strict) throw new StorageReadError(sharedRecordKey('singers', id));
      delete records[id];
    }
  }
  return applySharedRecords((parsed ?? {}) as Record<string, string[]>, records);
}

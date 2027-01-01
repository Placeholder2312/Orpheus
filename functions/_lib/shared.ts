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

export async function readLyricsOverrides(env: Env, strict = false): Promise<LyricsOverrides> {
  const parsed = await readStoredJson(env, LYRICS_KEY, { strict, throwOnReadFailure: true });
  if (parsed === undefined) return {};
  if (!isStoredObject(parsed)) {
    requireStoredShape(LYRICS_KEY, strict);
    return {};
  }
  const clean: LyricsOverrides = {};
  for (const [id, value] of Object.entries(parsed)) {
    const entry = value as { text?: unknown; updated?: unknown } | null;
    if (entry && typeof entry.text === 'string') {
      clean[id] = { text: entry.text, updated: typeof entry.updated === 'number' ? entry.updated : 0 };
    }
  }
  return clean;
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

export async function readCommunity(env: Env, strict = false): Promise<CommunitySong[]> {
  const parsed = await readStoredJson(env, COMMUNITY_KEY, { strict, throwOnReadFailure: true });
  if (parsed === undefined) return [];
  if (!Array.isArray(parsed)) {
    requireStoredShape(COMMUNITY_KEY, strict);
    return [];
  }
  return parsed as CommunitySong[];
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

export async function readMedleys(env: Env, strict = false): Promise<Record<string, StoredMedley>> {
  const parsed = await readStoredJson(env, MEDLEYS_KEY, { strict });
  if (parsed === undefined) return {};
  if (!isStoredObject(parsed)) {
    requireStoredShape(MEDLEYS_KEY, strict);
    return {};
  }
  return parsed as Record<string, StoredMedley>;
}

/** Guitar chords typed on the song page, kept apart from the set like lyric edits. `tonic` is the key they were typed in. */
export type ChordSheets = Record<string, { text: string; tonic: number | null }>;

export const CHORDS_KEY = 'chords.json';

/** Points on a song that everyone sees: seconds from the start. */
export type Markers = Record<string, { t: number }[]>;
export const MARKERS_KEY = 'markers.json';

/** What was worked out from a song's audio (the beat and the heard chords), kept so no device has to do it again. */
export type Analysis = Record<string, { grid?: unknown; heard?: { seconds: number; heard: [number, string][] } }>;
export const ANALYSIS_KEY = 'analysis.json';

/** Where each song starts and stops, set by anyone and seen on every device. The recording is never changed. */
export type Crops = Record<string, { start: number; end: number }>;
export const CROPS_KEY = 'crops.json';

export async function readCrops(env: Env, strict = false): Promise<Crops> {
  const parsed = await readStoredJson(env, CROPS_KEY, { strict });
  if (parsed === undefined) return {};
  if (!isStoredObject(parsed)) {
    requireStoredShape(CROPS_KEY, strict);
    return {};
  }
  return parsed as Crops;
}

export async function readAnalysis(env: Env, strict = false): Promise<Analysis> {
  const parsed = await readStoredJson(env, ANALYSIS_KEY, { strict });
  if (parsed === undefined) return {};
  if (!isStoredObject(parsed)) {
    requireStoredShape(ANALYSIS_KEY, strict);
    return {};
  }
  return parsed as Analysis;
}
export const MAX_MARKERS = 60;

export async function readMarkers(env: Env, strict = false): Promise<Markers> {
  const parsed = await readStoredJson(env, MARKERS_KEY, { strict });
  if (parsed === undefined) return {};
  if (!isStoredObject(parsed)) {
    requireStoredShape(MARKERS_KEY, strict);
    return {};
  }
  return parsed as Markers;
}

export async function readChords(env: Env, strict = false): Promise<ChordSheets> {
  const parsed = await readStoredJson(env, CHORDS_KEY, { strict });
  if (parsed === undefined) return {};
  if (!isStoredObject(parsed)) {
    requireStoredShape(CHORDS_KEY, strict);
    return {};
  }
  return parsed as ChordSheets;
}

/** Singer changes made on the song page, kept apart from the set like lyric edits. */
export const SINGERS_KEY = 'singers.json';

export async function readSingerOverrides(env: Env, strict = false): Promise<Record<string, string[]>> {
  const parsed = await readStoredJson(env, SINGERS_KEY, { strict });
  if (parsed === undefined) return {};
  if (!isStoredObject(parsed)) {
    requireStoredShape(SINGERS_KEY, strict);
    return {};
  }
  return parsed as Record<string, string[]>;
}

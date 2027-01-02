import { chainFor, medleyId } from './medley';
import { replaceCrops } from './crop';
import type { ChordSheet, Accidentals, FinalSection, FinalTrack, Medley, OrpheusSet, ReferenceSong, Song } from './types';
import { parseReferences } from './referenceModel';
import type { KeyMode } from './key';

import { AppError } from './errors';

export const PASSWORD_KEY = 'orpheus.adminPassword';
export const SET_KEY = 'orpheus.set.v1';
export const MAX_MP3_BYTES = 20 * 1024 * 1024;
export const AUDIO_CACHE_NAME = 'orpheus-audio-v1';
export const DEFAULT_A4 = 440;
export const SET_REFRESH_KEY = 'orpheus.set.refresh-at.v1';
export const SET_REFRESH_COOLDOWN_MS = 5 * 60 * 1000;

let backgroundSetRefresh: Promise<void> | null = null;
export const MIN_A4 = 400;
export const MAX_A4 = 470;

export function normalizeA4(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= MIN_A4 && value <= MAX_A4
    ? value
    : DEFAULT_A4;
}

export function defaultSet(): OrpheusSet {
  return { version: 0, accidentals: 'sharp', a4: DEFAULT_A4, songs: [] };
}

export function normalizeSong(raw: unknown): Song | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== 'string' || !value.id) return null;
  const title = typeof value.title === 'string' ? value.title : '';
  const singers = Array.isArray(value.singers)
    ? value.singers.filter((name): name is string => typeof name === 'string')
    : [];
  const tonic =
    typeof value.tonic === 'number' && Number.isFinite(value.tonic) && value.tonic >= 0 && value.tonic <= 11
      ? Math.round(value.tonic)
      : null;
  const mode: KeyMode | null =
    tonic !== null && (value.mode === 'major' || value.mode === 'minor') ? value.mode : null;
  const audioTonic =
    tonic !== null &&
    typeof value.audioTonic === 'number' &&
    Number.isInteger(value.audioTonic) &&
    value.audioTonic >= 0 &&
    value.audioTonic <= 11 &&
    value.audioTonic !== tonic
      ? value.audioTonic
      : null;
  const instrumental = typeof value.instrumental === 'string' ? value.instrumental : '';
  const vocals = typeof value.vocals === 'string' ? value.vocals : '';
  const guitar = typeof value.guitar === 'string' ? value.guitar : '';
  const duration =
    typeof value.duration === 'number' && Number.isFinite(value.duration) && value.duration > 0
      ? value.duration
      : 0;
  const lyrics = typeof value.lyrics === 'string' ? value.lyrics : '';
  const addedBy = typeof value.addedBy === 'string' ? value.addedBy : '';
  const transition = value.transition === true;
  const breakAfter = value.breakAfter === true && !transition;
  const breakLabel = breakAfter && typeof value.breakLabel === 'string' ? value.breakLabel.trim().slice(0, 20) : '';
  return { id: value.id, title, singers, tonic, mode, audioTonic, instrumental, vocals, guitar, duration, lyrics, transition, ...(breakAfter ? { breakAfter } : {}), ...(breakLabel ? { breakLabel } : {}), ...(addedBy ? { addedBy } : {}) };
}

export function parseSet(raw: unknown): OrpheusSet {
  if (!raw || typeof raw !== 'object') return defaultSet();
  const value = raw as Record<string, unknown>;
  const accidentals: Accidentals = value.accidentals === 'flat' ? 'flat' : 'sharp';
  const version =
    typeof value.version === 'number' && Number.isFinite(value.version) ? Math.floor(value.version) : 0;
  const a4 = normalizeA4(value.a4);
  const songs = Array.isArray(value.songs)
    ? value.songs.map(normalizeSong).filter((song): song is Song => song !== null)
    : [];
  const later = Array.isArray(value.later)
    ? value.later.map(normalizeSong).filter((song): song is Song => song !== null)
    : [];
  const community = Array.isArray(value.community)
    ? value.community.map(normalizeSong).filter((song): song is Song => song !== null)
    : [];
  const medleys: Record<string, Medley> = {};
  if (value.medleys && typeof value.medleys === 'object') {
    for (const [id, raw] of Object.entries(value.medleys as Record<string, unknown>)) {
      const medley = normalizeMedley(raw);
      if (medley) medleys[id] = medley;
    }
  }
  const chords: Record<string, ChordSheet> = {};
  if (value.chords && typeof value.chords === 'object') {
    for (const [id, entry] of Object.entries(value.chords as Record<string, Partial<ChordSheet> | null>)) {
      if (entry && typeof entry.text === 'string') chords[id] = { text: entry.text, tonic: typeof entry.tonic === 'number' ? entry.tonic : null };
    }
  }
  const markers: Record<string, { t: number }[]> = {};
  if (value.markers && typeof value.markers === 'object') {
    for (const [id, list] of Object.entries(value.markers as Record<string, unknown>)) {
      const times = Array.isArray(list) ? list.map((m) => (m as { t?: unknown })?.t).filter((t): t is number => typeof t === 'number' && Number.isFinite(t) && t >= 0) : [];
      if (times.length) markers[id] = times.map((t) => ({ t }));
    }
  }
  const crops: Record<string, { start: number; end: number }> = {};
  if (value.crops && typeof value.crops === 'object') {
    for (const [id, c] of Object.entries(value.crops as Record<string, { start?: unknown; end?: unknown }>)) {
      if (typeof c?.start === 'number' && typeof c.end === 'number' && c.start >= 0 && c.end > c.start) crops[id] = { start: c.start, end: c.end };
    }
  }
  const analysis = value.analysis && typeof value.analysis === 'object' && !Array.isArray(value.analysis) ? (value.analysis as OrpheusSet['analysis']) : undefined;
  return { version, accidentals, a4, songs, community, medleys, ...(Object.keys(crops).length ? { crops } : {}), ...(analysis && Object.keys(analysis).length ? { analysis } : {}), ...(Object.keys(markers).length ? { markers } : {}), ...(Object.keys(chords).length ? { chords } : {}), ...(later.length ? { later } : {}) };
}

export function normalizeMedley(raw: unknown): Medley | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as { audio?: Record<string, unknown> };
  const medley: Medley = {};
  const audio = value.audio;
  if (audio && typeof audio === 'object' && typeof audio.duration === 'number' && Array.isArray(audio.marks)) {
    medley.audio = {
      duration: audio.duration,
      marks: (audio.marks as { start?: unknown; next?: unknown }[]).map((m) => ({ start: Number(m?.start), next: Number(m?.next) })),
    };
    for (const kind of ['vocals', 'guitar', 'track'] as const) {
      const key = audio[kind];
      if (typeof key === 'string' && key) medley.audio[kind] = key;
    }
  }
  return medley;
}

/** Audio files of the joined recordings in use: songs that were unlinked or moved no longer need theirs. */
export function medleyKeys(set: Pick<OrpheusSet, 'songs' | 'medleys'>): string[] {
  const inUse = new Set(set.songs.map((song) => chainFor(set.songs, song.id)).map((chain) => (chain ? medleyId(chain) : '')));
  return Object.entries(set.medleys ?? {})
    .filter(([id]) => inUse.has(id))
    .flatMap(([, m]) => [m.audio?.vocals, m.audio?.guitar, m.audio?.track].filter((key): key is string => !!key));
}

/** Saves or removes the joined recording (needs the admin password). */
export async function saveMedley(
  id: string,
  audio: Medley['audio'] | null,
  password: string,
): Promise<Medley> {
  if (!navigator.onLine) throw new AppError('L-OFFLINE', 'You need to be online to save.');
  let response: Response;
  try {
    response = await fetch('/api/medley', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${password}` },
      body: JSON.stringify({ id, audio: audio ?? null }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new AppError('L-NET', 'Could not reach the server. Your changes were not saved.');
  }
  const body = (await response.json().catch(() => ({}))) as { error?: unknown; medley?: unknown };
  const medley = normalizeMedley(body.medley);
  if (!response.ok || !medley) {
    throw new AppError(`L-${response.status}`, typeof body.error === 'string' ? body.error : 'Could not save.');
  }
  const saved = readSavedSet();
  if (saved) saveSavedSet({ ...saved, medleys: { ...saved.medleys, [id]: medley } });
  return medley;
}

/** Checks a final track record from the server or the offline copy. */
export function normalizeFinalTrack(raw: unknown): FinalTrack | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const legacy = typeof value.audio === 'string' && value.audio ? value.audio : '';
  const vocals = typeof value.vocals === 'string' && value.vocals ? value.vocals : '';
  const instruments = typeof value.instruments === 'string' && value.instruments ? value.instruments : '';
  const dual = !!vocals && !!instruments;
  if ((value.vocals !== undefined || value.instruments !== undefined) && !dual) return null;
  if (!dual && !legacy) return null;
  const duration = Number(value.duration);
  if (!Number.isFinite(duration) || duration <= 0) return null;
  if (!Array.isArray(value.sections) || !value.sections.length || value.sections.length > 40) return null;
  const sections: FinalSection[] = [];
  const ids = new Set<string>();
  let previous = -1;
  for (const item of value.sections as unknown[]) {
    if (!item || typeof item !== 'object') return null;
    const section = item as Record<string, unknown>;
    if (typeof section.id !== 'string' || !section.id || ids.has(section.id)) return null;
    ids.add(section.id);
    if (section.kind !== 'song' && section.kind !== 'break') return null;
    const start = section.start;
    if (typeof start !== 'number' || !Number.isFinite(start) || start < 0 || start >= duration) return null;
    if (previous < 0 ? start !== 0 : !(start > previous)) return null;
    previous = start;
    const out: FinalSection = { id: section.id, kind: section.kind, start };
    if (section.kind === 'song') {
      if (typeof section.songId !== 'string' || !section.songId) return null;
      out.songId = section.songId;
    }
    if (typeof section.label === 'string' && section.label) out.label = section.label.slice(0, 30);
    sections.push(out);
  }
  return { ...(dual ? { vocals, instruments } : { audio: legacy }), duration, sections };
}

/** Every MP3 a final track plays, old single-track records included. */
export function finalAudioKeys(final: Pick<FinalTrack, 'audio' | 'vocals' | 'instruments'> | null | undefined): string[] {
  if (!final) return [];
  const keys = [final.vocals, final.instruments].filter((key): key is string => !!key);
  if (keys.length) return Array.from(new Set(keys));
  return final.audio ? [final.audio] : [];
}

const FINAL_CACHE_KEY = 'orpheus.final.v1';

/** Last final track fetched, used when the perform page is opened offline. */
export function readCachedFinalTrack(): FinalTrack | null {
  try {
    const raw = localStorage.getItem(FINAL_CACHE_KEY);
    return raw ? normalizeFinalTrack(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function saveCachedFinalTrack(final: FinalTrack | null): void {
  try {
    if (final) localStorage.setItem(FINAL_CACHE_KEY, JSON.stringify(final));
    else localStorage.removeItem(FINAL_CACHE_KEY);
  } catch {
    // offline copy is optional
  }
}

/** Reads the final track from the server and keeps a copy for offline use. */
export async function fetchFinalTrack(): Promise<FinalTrack | null> {
  if (!navigator.onLine) throw new AppError('F-OFFLINE', 'You need to be online to load the final track.');
  let response: Response;
  try {
    response = await fetch('/api/final', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
  } catch {
    throw new AppError('F-NET', 'Could not reach the server.');
  }
  const body = (await response.json().catch(() => ({}))) as { final?: unknown; error?: unknown };
  if (!response.ok) {
    throw new AppError(`F-${response.status}`, typeof body.error === 'string' ? body.error : 'Could not load the final track.');
  }
  if (body.final === null || body.final === undefined) {
    saveCachedFinalTrack(null);
    return null;
  }
  const final = normalizeFinalTrack(body.final);
  if (!final) throw new AppError('F-DATA', 'Stored final track is unavailable or invalid.');
  saveCachedFinalTrack(final);
  return final;
}

/** Final track for a page, falling back to the saved copy when offline. */
export async function loadFinalTrack(): Promise<{ final: FinalTrack | null; offline: boolean }> {
  try {
    return { final: await fetchFinalTrack(), offline: false };
  } catch {
    return { final: readCachedFinalTrack(), offline: true };
  }
}

/** Saves or removes the final track (needs the admin password). */
export async function saveFinalTrack(final: FinalTrack | null, password: string): Promise<FinalTrack | null> {
  if (!navigator.onLine) throw new AppError('F-OFFLINE', 'You need to be online to save.');
  let response: Response;
  try {
    response = await fetch('/api/final', {
      method: final ? 'PUT' : 'DELETE',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${password}` },
      body: final ? JSON.stringify({ final }) : undefined,
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new AppError('F-NET', 'Could not reach the server. Your changes were not saved.');
  }
  const body = (await response.json().catch(() => ({}))) as { error?: unknown; final?: unknown };
  if (!response.ok) {
    throw new AppError(`F-${response.status}`, typeof body.error === 'string' ? body.error : 'Could not save.');
  }
  const saved = final ? normalizeFinalTrack(body.final) : null;
  if (final && !saved) throw new AppError('F-DATA', 'The server sent back an invalid final track.');
  saveCachedFinalTrack(saved);
  return saved;
}

/** The main set followed by the songs singers added. */
export function allSongs(set: Pick<OrpheusSet, 'songs' | 'community' | 'later'>): Song[] {
  return [...set.songs, ...(set.community ?? []), ...(set.later ?? [])];
}

export function readSavedSet(): OrpheusSet | null {
  try {
    const raw = localStorage.getItem(SET_KEY);
    if (!raw) return null;
    return parseSet(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveSavedSet(set: OrpheusSet): void {
  try {
    localStorage.setItem(SET_KEY, JSON.stringify(set));
  } catch {
    // private mode or full storage: the online API remains the source of truth
  }
}

/** Saves who sings a song, as changed on the song page. */
export async function saveSingers(id: string, singers: string[]): Promise<string[]> {
  if (!navigator.onLine) throw new AppError('L-OFFLINE', 'You need to be online to change singers.');
  let response: Response;
  try {
    response = await fetch('/api/singers', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, singers }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new AppError('L-NET', 'Could not reach the server. The singers were not saved.');
  }
  const body = (await response.json().catch(() => ({}))) as { error?: unknown; singers?: string[] };
  if (!response.ok || !body.singers) throw new AppError('L-SAVE', typeof body.error === 'string' ? body.error : 'Could not save the singers.');
  return body.singers;
}

/** Saves lyrics that a singer edited. Everyone gets them the next time they open the app online. */
export async function saveLyrics(id: string, text: string): Promise<string> {
  if (!navigator.onLine) throw new AppError('L-OFFLINE', 'You need to be online to save lyric changes.');
  let response: Response;
  try {
    response = await fetch('/api/lyrics', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, text }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new AppError('L-NET', 'Could not reach the server. Your changes were not saved.');
  }
  if (!response.ok) {
    let message = 'Could not save the lyrics.';
    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === 'string') message = body.error;
    } catch {
      // keep the default message
    }
    throw new AppError(`L-${response.status}`, message);
  }
  const saved = readSavedSet();
  if (saved) {
    saveSavedSet({ ...saved, songs: saved.songs.map((song) => (song.id === id ? { ...song, lyrics: text } : song)) });
  }
  return text;
}

/** Saves guitar chords typed on the song page; empty text removes them. */
export async function saveChords(id: string, text: string, tonic: number | null): Promise<void> {
  if (!navigator.onLine) throw new AppError('C-OFFLINE', 'You need to be online to save chords.');
  let response: Response;
  try {
    response = await fetch('/api/chords', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, text, tonic }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new AppError('C-NET', 'Could not reach the server. Your chords were not saved.');
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: unknown };
    throw new AppError(`C-${response.status}`, typeof body.error === 'string' ? body.error : 'Could not save the chords.');
  }
  const saved = readSavedSet();
  if (saved) {
    const chords = { ...saved.chords };
    if (text.trim()) chords[id] = { text, tonic };
    else delete chords[id];
    saveSavedSet({ ...saved, chords });
  }
}

/** Saves a song's markers for everyone; the list replaces what was there. */
export async function saveMarkers(id: string, markers: { t: number }[]): Promise<void> {
  if (!navigator.onLine) throw new AppError('M-OFFLINE', 'You need to be online to change markers.');
  let response: Response;
  try {
    response = await fetch('/api/markers', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, markers }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new AppError('M-NET', 'Could not reach the server. The marker was not saved.');
  }
  if (!response.ok) throw new AppError(`M-${response.status}`, 'Could not save the marker.');
  const saved = readSavedSet();
  if (saved) {
    const all = { ...saved.markers };
    if (markers.length) all[id] = markers;
    else delete all[id];
    saveSavedSet({ ...saved, markers: all });
  }
}

export async function loadSet(background = false): Promise<{ set: OrpheusSet; offline: boolean; error?: string }> {
  let error: string | undefined;
  if (navigator.onLine) {
    rememberSetRefresh();
    // The set is read from many stored records, so one slow or failed try is retried once before calling it offline.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await fetch(background ? '/api/set?background=1' : '/api/set', { cache: 'no-store', signal: AbortSignal.timeout(attempt ? 12000 : 8000) });
        if (!response.ok) throw new AppError(`S-${response.status}`, `Set request failed (${response.status})`);
        const set = parseSet(await response.json());
        saveSavedSet(set);
        rememberSetRefresh();
        replaceCrops(set.crops ?? {});
        return { set, offline: false };
      } catch (caught) {
        // remember why, so the Set screen can say so
        error = caught instanceof AppError ? caught.code : caught instanceof DOMException && caught.name === 'TimeoutError' ? 'S-TIMEOUT' : 'S-NET';
      }
    }
  }
  const saved = readSavedSet();
  return { set: saved ?? defaultSet(), offline: true, error };
}

/**
 * For pages a singer opens: the saved set at once, so nothing waits on the network, while the latest is fetched and
 * saved behind it for the next visit (the home screen always refreshes it first). The first ever visit has no saved copy and waits.
 */
function rememberSetRefresh(now = Date.now()): void {
  try {
    localStorage.setItem(SET_REFRESH_KEY, String(now));
  } catch {
    // The in-flight guard still prevents duplicate refreshes in this page when storage is unavailable.
  }
}

function refreshSetInBackground(): void {
  if (backgroundSetRefresh || !navigator.onLine) return;
  try {
    const last = Number(localStorage.getItem(SET_REFRESH_KEY));
    const now = Date.now();
    if (Number.isFinite(last) && last > 0 && now >= last && now - last < SET_REFRESH_COOLDOWN_MS) return;
    // Reserve the window synchronously so other tabs do not start the same expensive refresh.
    rememberSetRefresh(now);
  } catch {
    // Continue without cross-tab throttling when local storage is unavailable.
  }
  backgroundSetRefresh = loadSet(true).then(() => undefined).finally(() => {
    backgroundSetRefresh = null;
  });
}

export async function loadSetFast(): Promise<{ set: OrpheusSet; offline: boolean; error?: string }> {
  const saved = readSavedSet();
  if (!saved) return loadSet();
  refreshSetInBackground();
  return { set: saved, offline: false };
}

const REFERENCES_CACHE_KEY = 'orpheus.references.v1';

/** Last reference list fetched, used when the reference page is opened offline. */
export function readCachedReferences(): ReferenceSong[] {
  try {
    const raw = localStorage.getItem(REFERENCES_CACHE_KEY);
    if (!raw) return [];
    return parseReferences(JSON.parse(raw)) ?? [];
  } catch {
    return [];
  }
}

function saveCachedReferences(references: ReferenceSong[]): void {
  try {
    localStorage.setItem(REFERENCES_CACHE_KEY, JSON.stringify(references));
  } catch {
    // offline copy is optional
  }
}

/** Reads the reference songs from the server. A damaged document is an error, not an empty list. */
export async function fetchReferences(): Promise<ReferenceSong[]> {
  if (!navigator.onLine) throw new AppError('R-OFFLINE', 'You need to be online to load reference songs.');
  let response: Response;
  try {
    response = await fetch('/api/references', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
  } catch {
    throw new AppError('R-NET', 'Could not reach the server.');
  }
  const body = (await response.json().catch(() => ({}))) as { references?: unknown; error?: unknown };
  if (!response.ok) {
    throw new AppError(`R-${response.status}`, typeof body.error === 'string' ? body.error : 'Could not load reference songs.');
  }
  const references = parseReferences(body.references);
  if (!references) throw new AppError('R-DATA', 'Stored reference songs are unavailable or invalid.');
  saveCachedReferences(references);
  return references;
}

/** Reference songs for a page, falling back to the saved copy when offline. */
export async function loadReferences(): Promise<{ references: ReferenceSong[]; offline: boolean; error?: string }> {
  try {
    return { references: await fetchReferences(), offline: false };
  } catch (caught) {
    const error = caught instanceof AppError ? caught.code : 'R-NET';
    return { references: readCachedReferences(), offline: true, error };
  }
}

/** Replaces the reference list (admin password needed on the server). */
export async function putReferences(password: string, references: ReferenceSong[]): Promise<ReferenceSong[]> {
  if (!navigator.onLine) throw new AppError('R-OFFLINE', 'You need to be online to save reference songs.');
  let response: Response;
  try {
    response = await fetch('/api/references', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${password}` },
      body: JSON.stringify({ references }),
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    throw new AppError('R-NET', 'Could not reach the server. The reference songs were not saved.');
  }
  const body = (await response.json().catch(() => ({}))) as { references?: unknown; error?: unknown };
  if (!response.ok) {
    throw new AppError(`R-${response.status}`, typeof body.error === 'string' ? body.error : 'Could not save reference songs.');
  }
  const saved = parseReferences(body.references);
  if (!saved) throw new AppError('R-DATA', 'The server sent back invalid reference songs.');
  saveCachedReferences(saved);
  return saved;
}

export function getStoredPassword(): string {
  try {
    return localStorage.getItem(PASSWORD_KEY) ?? '';
  } catch {
    return '';
  }
}

export function storePassword(password: string): void {
  try {
    if (password) localStorage.setItem(PASSWORD_KEY, password);
    else localStorage.removeItem(PASSWORD_KEY);
  } catch {
    // ignore storage failures
  }
}

async function responseError(response: Response): Promise<string> {
  if (response.status === 401) return 'Wrong password (or ADMIN_PASSWORD is not set).';
  try {
    const data = (await response.json()) as { error?: string };
    if (data.error) return data.error;
  } catch {
    // ignore malformed error bodies
  }
  return `Request failed (${response.status}).`;
}

/** A stored MP3 that no song uses, with the song it was removed from when known. */
export interface BinFile {
  key: string;
  name?: string;
  size?: number;
  record?: { song: Song; part: 'instrumental' | 'vocals' | 'guitar'; removedAt: number };
}

async function binRequest(password: string, init?: RequestInit): Promise<{ files?: BinFile[]; deleted?: string[] }> {
  let response: Response;
  try {
    response = await fetch('/api/admin/bin', { ...init, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${password}` } });
  } catch {
    throw new AppError('B-NET', 'Could not reach the server.');
  }
  if (!response.ok) throw new AppError(`B-${response.status}`, await responseError(response));
  return (await response.json()) as { files?: BinFile[]; deleted?: string[] };
}

export async function fetchBin(password: string): Promise<BinFile[]> {
  return (await binRequest(password)).files ?? [];
}

export async function deleteBinFiles(password: string, keys: string[]): Promise<string[]> {
  return (await binRequest(password, { method: 'DELETE', body: JSON.stringify({ keys }) })).deleted ?? [];
}

export async function putSet(password: string, set: OrpheusSet): Promise<OrpheusSet> {
  const response = await fetch('/api/admin/set', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${password}`,
    },
    body: JSON.stringify({ accidentals: set.accidentals, a4: set.a4, songs: set.songs, later: set.later ?? [] }),
  });
  if (!response.ok) throw new AppError(`A-${response.status}`, await responseError(response));
  const saved = parseSet(await response.json());
  saveSavedSet(saved);
  return saved;
}

export function uploadMp3(
  file: File,
  password: string,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<{ key: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AppError('U-STOP', 'Upload cancelled.'));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/admin/upload');
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.onabort = () => reject(new AppError('U-STOP', 'Upload cancelled.'));
    xhr.setRequestHeader('Authorization', `Bearer ${password}`);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.min(1, event.loaded / event.total));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const data = JSON.parse(xhr.responseText) as { key?: string };
          if (typeof data.key === 'string' && data.key) resolve({ key: data.key });
          else reject(new AppError('U-KEY', 'Upload response did not include a key.'));
        } catch {
          reject(new AppError('U-RESP', 'Could not read the upload response.'));
        }
        return;
      }
      let message = `Upload failed (${xhr.status}).`;
      if (xhr.status === 401) message = 'Wrong password (or ADMIN_PASSWORD is not set).';
      else if (xhr.status === 413) message = 'MP3 files must be 20 MB or smaller.';
      else if (xhr.status === 415) message = 'That file is not audio. Please choose an MP3.';
      else {
        try {
          const data = JSON.parse(xhr.responseText) as { error?: string };
          if (data.error) message = data.error;
        } catch {
          // keep status message
        }
      }
      reject(new AppError(`U-${xhr.status}`, message));
    };
    xhr.onerror = () => reject(new AppError('U-NET', 'Network error while uploading.'));
    const form = new FormData();
    form.append('file', file, file.name || 'track.mp3');
    xhr.send(form);
  });
}

export async function decodeDuration(file: File): Promise<number> {
  const context = new AudioContext();
  try {
    const data = await file.arrayBuffer();
    const buffer = await context.decodeAudioData(data);
    if (!Number.isFinite(buffer.duration) || buffer.duration <= 0) {
      throw new AppError('U-DUR', 'Could not read the audio duration.');
    }
    return buffer.duration;
  } finally {
    await context.close().catch(() => {});
  }
}

export function audioUrl(key: string): string {
  return `/api/audio/${key}`;
}

export function audioRequest(key: string): Request {
  return new Request(new URL(audioUrl(key), location.origin).href);
}

export async function getCachedAudio(key: string): Promise<Response | null> {
  if (!key || !('caches' in window)) return null;
  try {
    const cache = await caches.open(AUDIO_CACHE_NAME);
    return (await cache.match(audioRequest(key))) ?? null;
  } catch {
    return null;
  }
}

export async function isAudioCached(key: string): Promise<boolean> {
  return !!(key && (await getCachedAudio(key)));
}

const STALL_MS = 20_000;
const DOWNLOAD_ATTEMPTS = 3;
const inFlight = new Map<string, Promise<void>>();

class DownloadError extends AppError {
  constructor(
    code: string,
    message: string,
    readonly retry: boolean,
  ) {
    super(code, message);
  }
}

/** True when the bytes start like an MP3 (an ID3 tag or an MPEG audio frame sync). */
export function looksLikeMp3(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true;
  return bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
}

/** Reads the whole body, giving up if no bytes arrive for STALL_MS (a dead connection can hang forever). */
async function downloadBytes(url: string): Promise<Uint8Array<ArrayBuffer>> {
  const controller = new AbortController();
  let timer = window.setTimeout(() => controller.abort(), STALL_MS);
  const bump = (): void => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => controller.abort(), STALL_MS);
  };
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new DownloadError(`D-${response.status}`, `Download failed (${response.status}).`, response.status >= 500 || response.status === 429);
    }
    if ((response.headers.get('content-type') ?? '').includes('text/html')) {
      throw new DownloadError('D-HTML', 'The server sent a web page instead of audio.', false);
    }
    const expected = Number(response.headers.get('content-length')) || 0;
    const chunks: Uint8Array[] = [];
    let received = 0;
    const reader = response.body?.getReader();
    if (reader) {
      for (;;) {
        bump();
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
      }
    } else {
      const whole = new Uint8Array(await response.arrayBuffer());
      chunks.push(whole);
      received = whole.length;
    }
    if (expected && received < expected) throw new DownloadError('D-SHORT', 'The download was cut short.', true);
    const bytes = new Uint8Array(new ArrayBuffer(received));
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    if (!looksLikeMp3(bytes)) throw new DownloadError('D-MP3', 'The downloaded file is not a valid MP3.', true);
    return bytes;
  } catch (caught) {
    if (caught instanceof DownloadError) throw caught;
    const stalled = controller.signal.aborted;
    throw new DownloadError(
      stalled ? 'D-STALL' : 'D-NET',
      stalled ? 'The connection stalled.' : 'Network error while downloading.',
      true,
    );
  } finally {
    window.clearTimeout(timer);
  }
}

async function fetchIntoCache(key: string): Promise<void> {
  let lastError: Error = new AppError('D-GEN', 'Download failed.');
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt++) {
    try {
      const bytes = await downloadBytes(audioUrl(key));
      const cache = await caches.open(AUDIO_CACHE_NAME);
      // Only a complete, checked file is ever stored, so a half download can never be played.
      try {
        await cache.put(
          audioRequest(key),
          new Response(bytes, { headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(bytes.length) } }),
        );
      } catch (caught) {
        if (caught instanceof DOMException && caught.name === 'QuotaExceededError') {
          throw new DownloadError('D-QUOTA', 'Not enough storage on this phone to save this song.', false);
        }
        throw new DownloadError('D-SAVE', 'Could not save the song on this phone.', false);
      }
      return;
    } catch (caught) {
      lastError = caught instanceof Error ? caught : lastError;
      if (!(caught instanceof DownloadError) || !caught.retry || attempt === DOWNLOAD_ATTEMPTS) break;
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    }
  }
  throw lastError;
}

export async function downloadAudioToCache(key: string): Promise<void> {
  if (!key) throw new AppError('D-NOAUDIO', 'This song has no audio.');
  if (!('caches' in window)) throw new AppError('D-NOCACHE', 'Cache Storage is not available in this browser.');
  if (await getCachedAudio(key)) return;
  // One download per file at a time, even if the auto-sync and the button overlap.
  const running = inFlight.get(key);
  if (running) return running;
  const job = fetchIntoCache(key).finally(() => inFlight.delete(key));
  inFlight.set(key, job);
  return job;
}

/** Removes saved audio that is no longer in the set (old uploads), so storage does not grow forever. */
export async function pruneAudioCache(keep: readonly string[]): Promise<number> {
  let removed = 0;
  if (!('caches' in window)) return removed;
  // An empty list usually means a failed or empty set response, not "delete everything".
  if (!keep.some(Boolean)) return removed;
  try {
    const cache = await caches.open(AUDIO_CACHE_NAME);
    const wanted = new Set(keep.filter(Boolean).map((key) => audioRequest(key).url));
    for (const request of await cache.keys()) {
      if (!wanted.has(request.url) && (await cache.delete(request))) removed++;
    }
  } catch {
    // pruning is best effort
  }
  return removed;
}

/** Every audio key a song needs: the track, plus vocals and guitar when present. */
export function songAudioKeys(song: Pick<Song, 'instrumental' | 'vocals' | 'guitar'>): string[] {
  const keys: string[] = [];
  for (const key of [song.instrumental, song.vocals, song.guitar]) {
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

/** A song is ready offline only when every one of its audio files is cached. */
export async function isSongAudioCached(
  song: Pick<Song, 'instrumental' | 'vocals' | 'guitar'>,
): Promise<boolean> {
  const keys = songAudioKeys(song);
  if (!keys.length) return false;
  for (const key of keys) {
    if (!(await isAudioCached(key))) return false;
  }
  return true;
}

/** Caches the track, vocals and guitar (when present), skipping files already saved. */
export async function downloadSongAudio(
  song: Pick<Song, 'instrumental' | 'vocals' | 'guitar'>,
): Promise<void> {
  const keys = songAudioKeys(song);
  if (!keys.length) throw new AppError('D-NOAUDIO', 'This song has no audio.');
  // Ask the browser not to evict the saved songs when storage gets tight (best effort).
  void navigator.storage?.persist?.().catch(() => {});
  for (const key of keys) await downloadAudioToCache(key);
}

export async function fetchAudioBytes(key: string): Promise<ArrayBuffer> {
  if (!key) throw new AppError('P-NOKEY', 'This song has no audio yet.');
  const cached = await getCachedAudio(key);
  if (cached) return cached.arrayBuffer();
  let response: Response;
  try {
    response = await fetch(audioUrl(key));
  } catch {
    throw new AppError('P-OFFLINE', 'This song is not saved offline and the network is unavailable.');
  }
  if (!response.ok) throw new AppError(`P-${response.status}`, `Could not load audio (${response.status}).`);
  return response.arrayBuffer();
}

/* ---------- Singers adding songs ---------- */

const PASSCODE_KEY = 'orpheus.singerPasscode';
const NAME_KEY = 'orpheus.singerName';

export function getSingerPasscode(): string {
  try {
    return localStorage.getItem(PASSCODE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setSingerPasscode(value: string): void {
  try {
    if (value) localStorage.setItem(PASSCODE_KEY, value);
    else localStorage.removeItem(PASSCODE_KEY);
  } catch {
    // storage unavailable: the passcode is just asked again next time
  }
}

export function getSingerName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setSingerName(value: string): void {
  try {
    localStorage.setItem(NAME_KEY, value);
  } catch {
    // ignore
  }
}

async function communityRequest(path: string, passcode: string, init: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: { ...(init.headers ?? {}), 'X-Singer-Passcode': passcode },
      signal: AbortSignal.timeout(60000),
    });
  } catch {
    throw new AppError('C-NET', 'Could not reach the server. Check your connection and try again.');
  }
  if (!response.ok) {
    let message = 'Could not add the song.';
    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === 'string') message = body.error;
    } catch {
      // keep the default message
    }
    throw new AppError(`C-${response.status}`, message);
  }
  return response;
}

/** Uploads one finished MP3 and returns its storage key. */
export async function uploadCommunityAudio(bytes: Uint8Array<ArrayBuffer>, passcode: string): Promise<string> {
  const form = new FormData();
  form.append('file', new File([bytes], 'audio.mp3', { type: 'audio/mpeg' }));
  const response = await communityRequest('/api/community/upload', passcode, { method: 'POST', body: form });
  const data = (await response.json()) as { key?: unknown };
  if (typeof data.key !== 'string') throw new AppError('C-KEY', 'Upload response did not include a key.');
  return data.key;
}

export interface NewCommunitySong {
  id: string;
  title: string;
  addedBy: string;
  tonic: number | null;
  mode: 'major' | 'minor' | null;
  instrumental: string;
  vocals: string;
  duration: number;
}

export async function addCommunitySong(song: NewCommunitySong, passcode: string): Promise<Song> {
  const response = await communityRequest('/api/community/add', passcode, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(song),
  });
  const data = (await response.json()) as { song?: unknown };
  const saved = normalizeSong(data.song);
  if (!saved) throw new AppError('C-RESP', 'The server sent back something unexpected.');
  return saved;
}

export async function removeCommunitySong(password: string, id: string): Promise<void> {
  const response = await fetch(`/api/admin/community?id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${password}` },
  });
  if (!response.ok) throw new AppError(`A-${response.status}`, await responseError(response));
}

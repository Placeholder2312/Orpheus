import {
  DEFAULT_A4,
  MAX_A4,
  MIN_A4,
  deleteSharedRecord,
  json,
  readLyricsOverrides,
  readSingerOverrides,
  requireAdmin,
  storageWriteError,
  type ApiSet,
  type Env,
} from '../../_lib/shared';
import { BIN_KEY, readBin, removedAudio, type BinSong } from '../../_lib/bin';

interface StoredSong {
  id: string;
  title: string;
  singers: string[];
  tonic: number | null;
  audioTonic: number | null;
  mode: 'major' | 'minor' | null;
  instrumental: string;
  vocals: string;
  guitar: string;
  duration: number;
  lyrics: string;
  transition: boolean;
  breakAfter?: boolean;
  startPc?: number;
  breakLabel?: string;
}

export function validateSet(body: unknown):
  | { ok: true; accidentals: 'sharp' | 'flat'; a4: number; songs: StoredSong[] }
  | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Body must be a JSON object.' };
  }
  const input = body as Record<string, unknown>;
  if (input.accidentals !== 'sharp' && input.accidentals !== 'flat') {
    return { ok: false, error: 'accidentals must be "sharp" or "flat".' };
  }
  let a4 = DEFAULT_A4;
  if (input.a4 !== undefined) {
    if (
      typeof input.a4 !== 'number' ||
      !Number.isFinite(input.a4) ||
      input.a4 < MIN_A4 ||
      input.a4 > MAX_A4
    ) {
      return { ok: false, error: `a4 must be between ${MIN_A4} and ${MAX_A4} Hz.` };
    }
    a4 = input.a4;
  }
  if (!Array.isArray(input.songs)) {
    return { ok: false, error: 'songs must be an array.' };
  }

  const songs: StoredSong[] = [];
  for (let i = 0; i < input.songs.length; i++) {
    const raw = input.songs[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: `Song ${i} must be an object.` };
    }
    const song = raw as Record<string, unknown>;
    if (typeof song.id !== 'string' || !song.id.trim()) {
      return { ok: false, error: `Song ${i} needs a string id.` };
    }
    if (song.id.includes('+')) {
      return { ok: false, error: `Song ${i} has a "+" in its id, which Mashup ids use to join songs.` };
    }
    if (songs.some((item) => item.id === song.id)) {
      return { ok: false, error: `Two songs share the id "${song.id}".` };
    }
    if (typeof song.title !== 'string') {
      return { ok: false, error: `Song ${i} needs a string title.` };
    }
    const singers = Array.isArray(song.singers)
      ? song.singers
          .filter((name): name is string => typeof name === 'string')
          .map((name) => name.trim())
          .filter(Boolean)
      : [];
    if (!Array.isArray(song.singers)) {
      return { ok: false, error: `Song ${i} singers must be an array.` };
    }

    let tonic: number | null = null;
    if (song.tonic !== null && song.tonic !== undefined) {
      if (
        typeof song.tonic !== 'number' ||
        !Number.isInteger(song.tonic) ||
        song.tonic < 0 ||
        song.tonic > 11
      ) {
        return { ok: false, error: `Song ${i} tonic must be 0-11 or null.` };
      }
      tonic = song.tonic;
    }

    let audioTonic: number | null = null;
    if (song.audioTonic !== null && song.audioTonic !== undefined) {
      if (
        typeof song.audioTonic !== 'number' ||
        !Number.isInteger(song.audioTonic) ||
        song.audioTonic < 0 ||
        song.audioTonic > 11
      ) {
        return { ok: false, error: `Song ${i} audioTonic must be 0-11 or null.` };
      }
      audioTonic = tonic !== null && song.audioTonic !== tonic ? song.audioTonic : null;
    }

    let mode: 'major' | 'minor' | null = null;
    if (song.mode !== null && song.mode !== undefined) {
      if (song.mode !== 'major' && song.mode !== 'minor') {
        return { ok: false, error: `Song ${i} mode must be "major" or "minor" or null.` };
      }
      mode = song.mode;
    }
    if ((tonic === null) !== (mode === null)) {
      return { ok: false, error: `Song ${i} needs both tonic and mode, or neither.` };
    }

    if (typeof song.instrumental !== 'string') {
      return { ok: false, error: `Song ${i} instrumental must be a string.` };
    }
    if (song.vocals !== undefined && typeof song.vocals !== 'string') {
      return { ok: false, error: `Song ${i} vocals must be a string.` };
    }
    if (song.guitar !== undefined && typeof song.guitar !== 'string') {
      return { ok: false, error: `Song ${i} guitar must be a string.` };
    }
    if (typeof song.duration !== 'number' || !Number.isFinite(song.duration) || song.duration < 0) {
      return { ok: false, error: `Song ${i} duration must be a non-negative number.` };
    }

    if (song.lyrics !== undefined && typeof song.lyrics !== 'string') {
      return { ok: false, error: `Song ${i} lyrics must be a string.` };
    }
    const lyrics = typeof song.lyrics === 'string' ? song.lyrics : '';
    if (lyrics.length > 20000) {
      return { ok: false, error: `Song ${i} lyrics are too long (20,000 characters max).` };
    }

    let startPc: number | undefined;
    if (song.startPc !== null && song.startPc !== undefined) {
      if (typeof song.startPc !== 'number' || !Number.isInteger(song.startPc) || song.startPc < 0 || song.startPc > 11) {
        return { ok: false, error: `Song ${i} startPc must be 0-11.` };
      }
      startPc = song.startPc;
    }

    songs.push({
      id: song.id.trim(),
      title: song.title,
      singers,
      tonic,
      audioTonic,
      mode,
      instrumental: song.instrumental.trim(),
      vocals: typeof song.vocals === 'string' ? song.vocals.trim() : '',
      guitar: typeof song.guitar === 'string' ? song.guitar.trim() : '',
      duration: song.duration,
      lyrics,
      transition: song.transition === true,
      ...(startPc !== undefined ? { startPc } : {}),
      ...(song.breakAfter === true && song.transition !== true ? { breakAfter: true } : {}),
      ...(song.breakAfter === true && song.transition !== true && typeof song.breakLabel === 'string' && song.breakLabel.trim() ? { breakLabel: song.breakLabel.trim().slice(0, 20) } : {}),
    });
  }

  return { ok: true, accidentals: input.accidentals, a4, songs };
}

function checkedLater(later: unknown, set: { accidentals: string; a4: number }) {
  return validateSet({ accidentals: set.accidentals, a4: set.a4, songs: later });
}

export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  const denied = requireAdmin(request, env);
  if (denied) return denied;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }
  const checked = validateSet(body);
  if (!checked.ok) return json({ error: checked.error }, 400);

  let previous: ApiSet = { version: 0, accidentals: 'sharp', a4: DEFAULT_A4, songs: [] };
  let previousText = JSON.stringify(previous);
  const current = await env.STORE.get('set.json');
  if (current) {
    try {
      const parsed = JSON.parse(current) as ApiSet;
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.songs)) {
        previous = parsed;
        previousText = current;
      }
    } catch {
      // keep the default previous copy when the stored set is invalid JSON
    }
  }

  const next: ApiSet = {
    version: (typeof previous.version === 'number' ? previous.version : 0) + 1,
    accidentals: checked.accidentals,
    a4: checked.a4,
    songs: checked.songs,
  };
  // A dashboard from before "save for later" sends no list, so keep the stored one.
  const sentLater = (body as { later?: unknown }).later;
  const kept = checkedLater(sentLater === undefined ? (previous.later ?? []) : sentLater, checked);
  if (!kept.ok) return json({ error: kept.error }, 400);
  const active = new Set(checked.songs.map((song) => song.id));
  const later = kept.songs.filter((song) => !active.has(song.id));
  if (later.length) next.later = later;
  const previousSongs = [...previous.songs, ...(previous.later ?? [])];
  // The dashboard stays the master: a song whose lyrics it changed (or removed) drops the singers' edit.
  const overrides = await readLyricsOverrides(env);
  const before = new Map<string, string>();
  for (const song of previousSongs as { id?: unknown; lyrics?: unknown }[]) {
    if (typeof song.id === 'string') before.set(song.id, typeof song.lyrics === 'string' ? song.lyrics : '');
  }
  const nextSongs = [...checked.songs, ...later];
  const stillThere = new Set(nextSongs.map((song) => song.id));
  // Removed files go to the recycle bin, with the words singers had saved for the song.
  const withWords = (previousSongs as BinSong[]).map((song) => (overrides[song.id] ? { ...song, lyrics: overrides[song.id].text } : song));
  const removed = removedAudio(withWords, nextSongs as unknown as BinSong[], Date.now());
  const clearedLyrics: string[] = [];
  for (const id of Object.keys(overrides)) {
    const song = nextSongs.find((item) => item.id === id);
    if (!stillThere.has(id) || (song && song.lyrics !== before.get(id))) {
      delete overrides[id];
      clearedLyrics.push(id);
    }
  }
  // Likewise a song whose singers the dashboard changed (or removed) drops the song-page change.
  const singers = await readSingerOverrides(env);
  const namesBefore = new Map((previousSongs as { id?: string; singers?: string[] }[]).map((song) => [song.id, JSON.stringify(song.singers ?? [])]));
  const clearedSingers: string[] = [];
  for (const id of Object.keys(singers)) {
    const song = nextSongs.find((item) => item.id === id);
    if (namesBefore.has(id) && (!song || JSON.stringify(song.singers) !== namesBefore.get(id))) {
      delete singers[id];
      clearedSingers.push(id);
    }
  }
  try {
    await env.STORE.put('set.prev.json', previousText);
    if (Object.keys(removed).length) await env.STORE.put(BIN_KEY, JSON.stringify({ ...(await readBin(env)), ...removed }));
    await env.STORE.put('set.json', JSON.stringify(next));
    for (const id of clearedLyrics) await deleteSharedRecord(env, 'lyrics', id);
    for (const id of clearedSingers) await deleteSharedRecord(env, 'singers', id);
  } catch (error) {
    return json({ error: storageWriteError(error) }, 503);
  }
  return json(next);
};

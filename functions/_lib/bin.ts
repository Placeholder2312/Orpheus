import { readCommunity, readMedleys, type Env } from './shared';

/** Which song and part each removed MP3 came from, so the dashboard can name it and put it back. */
export const BIN_KEY = 'bin.json';
export const AUDIO_PARTS = ['instrumental', 'vocals', 'guitar'] as const;
export type AudioPart = (typeof AUDIO_PARTS)[number];
export type BinSong = { id: string; transition?: boolean } & Record<string, unknown>;
export interface BinRecord {
  song: BinSong;
  part: AudioPart;
  removedAt: number;
}

export async function readBin(env: Env): Promise<Record<string, BinRecord>> {
  try {
    const parsed = JSON.parse((await env.STORE.get(BIN_KEY)) ?? '{}') as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, BinRecord>) : {};
  } catch {
    return {};
  }
}

/** Files that were on a song before this save and are on none after it. */
export function removedAudio(previous: readonly BinSong[], next: readonly BinSong[], now: number): Record<string, BinRecord> {
  const kept = new Set(next.flatMap((song) => AUDIO_PARTS.map((part) => song[part])));
  const removed: Record<string, BinRecord> = {};
  for (const song of previous) {
    for (const part of AUDIO_PARTS) {
      const key = song[part];
      if (typeof key === 'string' && key && !kept.has(key)) removed[key] = { song, part, removedAt: now };
    }
  }
  return removed;
}

/** Every MP3 something still plays. Throws when the set cannot be read, so nothing is mistaken for unused. */
export async function usedAudio(env: Env): Promise<Set<string>> {
  const raw = await env.STORE.get('set.json');
  const set = raw ? (JSON.parse(raw) as { songs?: unknown; later?: BinSong[] }) : { songs: [] };
  if (!Array.isArray(set.songs)) throw new Error('unreadable set');
  const songs = set.songs as BinSong[];
  const used = new Set<string>();
  for (const song of [...songs, ...(set.later ?? []), ...((await readCommunity(env)) as unknown as BinSong[])]) {
    for (const part of AUDIO_PARTS) if (typeof song[part] === 'string' && song[part]) used.add(song[part] as string);
  }
  // A joined recording counts only while its songs are still linked in that order.
  for (const [id, medley] of Object.entries(await readMedleys(env))) {
    const ids = id.split('+');
    const first = songs.findIndex((song) => song.id === ids[0]);
    const linked =
      first >= 0 &&
      !songs[first - 1]?.transition &&
      ids.every((songId, i) => songs[first + i]?.id === songId && (i === ids.length - 1 ? !songs[first + i].transition || first + i === songs.length - 1 : songs[first + i].transition));
    if (!linked) continue;
    for (const key of [medley.audio?.vocals, medley.audio?.guitar, medley.audio?.track]) if (key) used.add(key);
  }
  return used;
}

// What Practice lists. Kept apart from the Practice screen so Home can count progress without loading it.
import { chainFor, joinedAudio, medleyId } from './medley';
import { baseShift } from './music';
import { partKey } from './parts';
import type { OrpheusSet } from './types';

export interface Item {
  id: string;
  title: string;
  vocals: string;
  guitar: string;
  track: string;
  /** Semitones to the dashboard key. A singer's own Lower / Higher is ignored on purpose. */
  shift: number;
  /** The admin's first note as it sounds in the group key (0-11); missing means read it from the vocals. */
  pc?: number;
  /** Changes when the key, recording or first note does, so old ticks do not carry over. */
  version: string;
}

/** The set as singers start it: songs joined into one recording are one item. */
export function practiceItems(set: OrpheusSet): Item[] {
  const items: Item[] = [];
  const done = new Set<string>();
  for (const song of set.songs) {
    if (done.has(song.id)) continue;
    const chain = chainFor(set.songs, song.id);
    const joined = chain ? joinedAudio(set.medleys?.[medleyId(chain)], chain) : null;
    const whole = chain && joined?.vocals ? { chain, audio: joined } : null;
    whole?.chain.forEach((item) => done.add(item.id));
    const vocals = whole ? whole.audio.vocals! : partKey(song, 'vocals');
    // a joined recording is already made in the performance keys
    const shift = whole ? 0 : baseShift(song);
    const pc = song.startPc === undefined ? undefined : (((song.startPc + baseShift(song)) % 12) + 12) % 12;
    items.push({
      id: song.id,
      title: whole ? whole.chain.map((item) => item.title || 'Untitled').join(' → ') : song.title || 'Untitled',
      vocals,
      guitar: whole ? (whole.audio.guitar ?? '') : partKey(song, 'guitar'),
      track: whole ? (whole.audio.track ?? '') : partKey(song, 'track'),
      shift,
      pc,
      version: `${song.tonic}|${vocals}|${pc ?? 'auto'}`,
    });
  }
  return items;
}

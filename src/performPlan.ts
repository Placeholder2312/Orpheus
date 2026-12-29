/** What Performance plays: each song on its own, or a linked mashup's one joined recording. */
import { chainFor, joinedAudio, medleyId, type Mark } from './medley';
import { partsOf } from './parts';
import type { Medley, OrpheusSet, Song } from './types';

export interface PerformItem {
  /** The song, or the joined mashup, exactly as Performance plays it. */
  song: Song;
  /** The set songs it covers, in playing order. One for a normal song. */
  chain: Song[];
  /** The admin's joined recording, when this item plays one. */
  joined: NonNullable<Medley['audio']> | null;
  /** Where each next song starts inside the joined recording; empty otherwise. */
  marks: Mark[];
}

export interface PerformPlan {
  items: PerformItem[];
  /** Joined mashups by their synthetic song id. */
  groups: Map<string, PerformItem>;
}

function joinedSong(chain: readonly Song[], audio: NonNullable<Medley['audio']>): Song {
  const first = chain[0];
  const last = chain[chain.length - 1];
  return {
    ...first,
    id: medleyId(chain),
    title: chain.map((song) => song.title || 'Untitled').join(' → '),
    singers: [...new Set(chain.flatMap((song) => song.singers))],
    // Only the recordings in the joined mashup are available to play.
    instrumental: audio.track ?? '',
    vocals: audio.vocals ?? '',
    guitar: audio.guitar ?? '',
    duration: audio.duration,
    lyrics: chain
      .map((song) => (song.lyrics ?? '').trim())
      .filter(Boolean)
      .join('\n\n'),
    // A joined recording is already made in the performance keys.
    audioTonic: null,
    transition: last.transition === true,
    breakAfter: last.breakAfter === true,
    breakLabel: last.breakLabel,
  };
}

/** Builds the show order, folding each linked chain that has a valid joined recording into one item. */
export function buildPerformPlan(set: OrpheusSet): PerformPlan {
  const items: PerformItem[] = [];
  const groups = new Map<string, PerformItem>();
  const used = new Set<string>();
  for (const song of set.songs) {
    if (used.has(song.id)) continue;
    const chain = chainFor(set.songs, song.id);
    if (chain) {
      const audio = joinedAudio(set.medleys?.[medleyId(chain)], chain);
      if (audio) {
        const item: PerformItem = {
          song: joinedSong(chain, audio),
          chain,
          joined: audio,
          marks: audio.marks,
        };
        items.push(item);
        groups.set(item.song.id, item);
        chain.forEach((member) => used.add(member.id));
        continue;
      }
    }
    if (partsOf(song).length) items.push({ song, chain: [song], joined: null, marks: [] });
    used.add(song.id);
  }
  return { items, groups };
}

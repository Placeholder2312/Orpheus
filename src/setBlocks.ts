/**
 * The Admin setlist as blocks: a song on its own, or a Mashup whose songs move together. A Break sits after a block and stays in
 * its place when blocks move. Storage is unchanged: `transition` links a song to the next and `breakAfter` sits on a block's
 * last song. Every operation here is pure and returns a new song list.
 */
import { chainFor, joinedAudio, medleyId } from './medley';
import type { Medley, Song } from './types';

export interface Block {
  songs: Song[];
  break: boolean;
  breakLabel?: string;
}

export function toBlocks(songs: readonly Song[]): Block[] {
  const blocks: Block[] = [];
  let group: Song[] = [];
  songs.forEach((song, i) => {
    group.push(song);
    if (song.transition && i < songs.length - 1) return;
    blocks.push({ songs: group, break: group.some((item) => item.breakAfter === true), breakLabel: group.map((item) => item.breakLabel).find(Boolean) });
    group = [];
  });
  return blocks;
}

export function fromBlocks(blocks: readonly Block[]): Song[] {
  return blocks.flatMap((block) =>
    block.songs.map((song, i) => {
      const last = i === block.songs.length - 1;
      const { breakAfter: _after, breakLabel: _label, ...rest } = song;
      return {
        ...rest,
        transition: !last,
        ...(last && block.break ? { breakAfter: true, ...(block.breakLabel ? { breakLabel: block.breakLabel } : {}) } : {}),
      };
    }),
  );
}

const indexOfSong = (blocks: readonly Block[], id: string): number => blocks.findIndex((block) => block.songs.some((song) => song.id === id));

/** Moves a whole block to a gap: 0 is above the first block, `length` below the last. */
export function moveBlock(songs: readonly Song[], from: number, gap: number): Song[] {
  const blocks = toBlocks(songs);
  if (from < 0 || from >= blocks.length || gap < 0 || gap > blocks.length || gap === from || gap === from + 1) return [...songs];
  // A Break marks a place in the show, not a block: it stays where it is while the blocks move past it.
  const breaks = blocks.map(({ break: on, breakLabel }) => ({ break: on, breakLabel }));
  const [block] = blocks.splice(from, 1);
  blocks.splice(gap > from ? gap - 1 : gap, 0, block);
  return fromBlocks(blocks.map((item, i) => ({ ...item, ...breaks[i] })));
}

/**
 * Puts a new song after the block that holds `after` (null: at the start). With `join` it becomes that Mashup's
 * last member. With `beforeBreak` it goes before that block's Break. A Break stays in its place as songs are inserted,
 * and a song that says it plays straight into the next one stays linked to what follows.
 */
export function insertSong(songs: readonly Song[], song: Song, after: string | null, join = false, beforeBreak = false): Song[] {
  const blocks = toBlocks(songs);
  const at = after === null ? -1 : indexOfSong(blocks, after);
  const breaks = blocks.map(({ break: on, breakLabel }) => ({ break: on, breakLabel }));
  let fresh: Block = { songs: [song], break: song.breakAfter === true, breakLabel: song.breakLabel };
  const pos = after !== null && at < 0 ? blocks.length : at + 1;
  if (join && at >= 0) blocks[at] = { ...blocks[at], songs: [...blocks[at].songs, song] };
  else {
    if (beforeBreak && at >= 0 && blocks[at].break) {
      breaks[at] = { break: false, breakLabel: undefined };
      fresh = { ...fresh, break: true, breakLabel: blocks[at].breakLabel };
    }
    // the song before which it was to go has gone: the end is the safe place
    blocks.splice(pos, 0, fresh);
  }
  const placed = blocks.map((block, i) => {
    const old = breaks[i];
    return old ? { ...block, break: old.break, breakLabel: old.breakLabel } : { ...block, break: false, breakLabel: undefined };
  });
  if (!join && fresh.break && placed[pos]) {
    placed[pos] = { ...placed[pos], break: true, breakLabel: fresh.breakLabel ?? placed[pos].breakLabel };
  }
  const out = fromBlocks(placed);
  if (!song.transition) return out;
  return out.map((item, i) => (item.id === song.id && i < out.length - 1 ? { ...item, transition: true, breakAfter: undefined, breakLabel: undefined } : item));
}

/** Takes one member out of its Mashup, where it stands. The songs on either side keep their own links. */
export function separateSong(songs: readonly Song[], id: string): Song[] {
  const blocks = toBlocks(songs);
  const at = indexOfSong(blocks, id);
  if (at < 0 || blocks[at].songs.length < 2) return [...songs];
  const block = blocks[at];
  const i = block.songs.findIndex((song) => song.id === id);
  const parts = [block.songs.slice(0, i), [block.songs[i]], block.songs.slice(i + 1)].filter((part) => part.length);
  // the Break stays at the end of what was the block
  blocks.splice(at, 1, ...parts.map((part, n) => (n === parts.length - 1 ? { ...block, songs: part } : { songs: part, break: false })));
  return fromBlocks(blocks);
}

/**
 * Removes a song. The rest of its Mashup stays linked. When a whole block goes, its Break stays where it was in
 * the show, after the block before.
 */
export function removeSong(songs: readonly Song[], id: string): Song[] {
  const blocks = toBlocks(songs);
  const at = indexOfSong(blocks, id);
  if (at < 0) return [...songs];
  const block = blocks[at];
  const left = block.songs.filter((song) => song.id !== id);
  if (left.length) blocks[at] = { ...block, songs: left };
  else {
    blocks.splice(at, 1);
    const before = blocks[at - 1];
    if (block.break && before && !before.break) blocks[at - 1] = { ...before, break: true, breakLabel: block.breakLabel };
  }
  return fromBlocks(blocks);
}

/** Joins the block at `index` with the one below it into one Mashup. */
export function linkBlocks(songs: readonly Song[], index: number): Song[] {
  const blocks = toBlocks(songs);
  const [a, b] = [blocks[index], blocks[index + 1]];
  if (!a || !b) return [...songs];
  blocks.splice(index, 2, { ...b, songs: [...a.songs, ...b.songs] });
  return fromBlocks(blocks);
}

/** Adds, names or removes the Break after a block. */
export function setBreak(songs: readonly Song[], index: number, on: boolean, label?: string): Song[] {
  const blocks = toBlocks(songs);
  if (!blocks[index]) return [...songs];
  blocks[index] = { ...blocks[index], break: on, breakLabel: on ? label?.trim().slice(0, 20) || undefined : undefined };
  return fromBlocks(blocks);
}

/** Joined recordings that play in `before` and would not in `after`: membership or order has changed. */
export function lostRecordings(before: readonly Song[], after: readonly Song[], medleys: Record<string, Medley> | undefined): string[][] {
  const playing = (songs: readonly Song[]): Map<string, string[]> => {
    const found = new Map<string, string[]>();
    for (const song of songs) {
      const chain = chainFor(songs, song.id);
      if (chain && joinedAudio(medleys?.[medleyId(chain)], chain)) found.set(medleyId(chain), chain.map((item) => item.title || 'Untitled'));
    }
    return found;
  };
  const kept = playing(after);
  return [...playing(before)].filter(([id]) => !kept.has(id)).map(([, names]) => names);
}

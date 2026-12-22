/** Song-page pieces used only when linked songs are played as one. */
import { fetchAudioBytes } from './data';
import { chainFor, joinedAudio, medleyId, memoryLevel, sharedParts, type Mark, type MemoryLevel } from './medley';
import { baseShift } from './music';
import { partKey, PART_LABEL, PART_ORDER, type PartKind } from './parts';
import type { PlayerLoad } from './player';
import type { Medley, OrpheusSet, Song } from './types';
import { esc } from './ui';

export interface MedleyState {
  id: string;
  chain: Song[];
  joined: NonNullable<Medley['audio']> | null;
  text: Medley['text'];
  level: MemoryLevel;
  /** The recordings this phone can offer. */
  parts: PartKind[];
  /** The one recording to load when not all of them are loaded. */
  chosen: PartKind;
  marks: Mark[];
  duration: number;
  /** Stands in for a song where the page stores volume, key and position. */
  song: Song;
}

const failKey = (id: string): string => `orpheus:medley-failures:${id}`;
const loadingKey = (id: string): string => `orpheus:medley-loading:${id}`;
const choiceKey = (id: string): string => `orpheus:medley-part:${id}`;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // storage unavailable: memory protection then only lasts for this visit
  }
}

/** Set just before audio is decoded and cleared once it works: still there next time means the tab died. */
export function markLoading(id: string, loading: boolean): void {
  write(loadingKey(id), loading ? '1' : null);
}

export function recordFailure(id: string): void {
  write(failKey(id), String(Number(read(failKey(id)) ?? 0) + 1));
  markLoading(id, false);
}

export function forgetFailures(id: string): void {
  write(failKey(id), null);
  markLoading(id, false);
}

export function storeChoice(id: string, kind: PartKind): void {
  write(choiceKey(id), kind);
}

export function buildMedley(set: OrpheusSet, songId: string): MedleyState | null {
  const chain = chainFor(set.songs, songId);
  if (!chain) return null;
  const id = medleyId(chain);
  if (read(loadingKey(id))) recordFailure(id); // the last load never finished
  const saved = set.medleys?.[id];
  const joined = joinedAudio(saved, chain);
  const own = sharedParts(chain);
  const parts = joined ? PART_ORDER.filter((kind) => joined[kind]) : own.length ? own : (['vocals'] as PartKind[]);
  const duration = joined ? joined.duration : chain.reduce((sum, song) => sum + song.duration, 0);
  const marks: Mark[] = [];
  if (joined) marks.push(...joined.marks);
  else {
    let at = 0;
    for (const song of chain.slice(0, -1)) {
      at += song.duration;
      marks.push({ start: at, next: at });
    }
  }
  const level = memoryLevel({
    seconds: duration,
    recordings: joined ? parts.length : 1,
    deviceMemory: (navigator as Navigator & { deviceMemory?: number }).deviceMemory,
    failures: Number(read(failKey(id)) ?? 0),
  });
  const stored = read(choiceKey(id)) as PartKind | null;
  return {
    id,
    chain,
    joined,
    text: saved?.text ?? { songs: [], changes: [] },
    level,
    parts,
    chosen: stored && parts.includes(stored) ? stored : parts[0],
    marks,
    duration,
    song: {
      ...chain[0],
      id,
      title: chain.map((song) => song.title || 'Untitled').join(' → '),
      singers: [...new Set(chain.flatMap((song) => song.singers))],
      duration,
    },
  };
}

/** True when every recording is loaded and each gets a volume slider. */
export function fullMix(medley: MedleyState): boolean {
  return medley.joined !== null && medley.level === 0;
}

export function medleyParts(medley: MedleyState): PartKind[] {
  return fullMix(medley) ? medley.parts : [medley.chosen];
}

/** Loaders for the player. `onPlan` receives the automatic key change for each song once known. */
export function medleyLoaders(medley: MedleyState, onPlan: (plan: { at: number; shift: number }[]) => void): PlayerLoad {
  const load: PlayerLoad = {};
  let queue: Promise<unknown> = Promise.resolve(); // one decode at a time keeps the memory peak low
  const inTurn = <T>(job: () => Promise<T>): Promise<T> => {
    const next = queue.then(job, job);
    queue = next;
    return next;
  };
  for (const kind of medleyParts(medley)) {
    const joinedKey = medley.joined?.[kind];
    if (joinedKey) {
      load[kind] = () =>
        inTurn(async () => {
          onPlan([]); // a joined recording is made in the performance keys
          const audio = await import('./medleyAudio');
          return audio.toBuffer(await audio.decodeMono(await fetchAudioBytes(joinedKey)));
        });
    } else {
      load[kind] = async () => {
        const audio = await import('./medleyAudio');
        const { buffer, joins } = await audio.joinSongs(
          medley.chain.map((song) => {
            const key = partKey(song, kind) || PART_ORDER.map((k) => partKey(song, k)).find(Boolean) || '';
            return () => fetchAudioBytes(key);
          }),
        );
        medley.marks = joins.map((at) => ({ start: at, next: at }));
        medley.duration = buffer.duration;
        onPlan(medley.chain.map((song, i) => ({ at: i === 0 ? 0 : joins[i - 1], shift: baseShift(song) })));
        return buffer;
      };
    }
  }
  return load;
}

export function medleyControlsHtml(medley: MedleyState): string {
  const songs = medley.chain
    .map((song, i) => `<button type="button" class="btn small-btn" data-jump="${i}">${i + 1} · ${esc(song.title || 'Untitled')}</button>`)
    .join('');
  const changes = medley.marks
    .map((_, i) => `<button type="button" class="btn small-btn" data-change="${i}" aria-pressed="false">Repeat change ${medley.marks.length > 1 ? i + 1 : ''}</button>`)
    .join('');
  const choice =
    !fullMix(medley) && medley.parts.length > 1
      ? `<div class="medley-row" role="group" aria-label="Which recording to play"><span class="muted small">Play:</span>${medley.parts
          .map((kind) => `<button type="button" class="btn small-btn" data-part="${kind}" aria-pressed="${kind === medley.chosen}">${PART_LABEL[kind]}</button>`)
          .join('')}</div>`
      : '';
  const note = !medley.joined
    ? 'The songs play back to back. The real transition will be added later.'
    : medley.level > 0
      ? 'One recording plays at a time, to save this phone’s memory.'
      : '';
  return `<div class="medley-controls">
    <div class="medley-row">${songs}${changes}</div>
    ${choice}
    ${note ? `<p class="muted small">${note}</p>` : ''}
  </div>`;
}

interface Section {
  key: string;
  heading: string;
  text: string;
  list: 'songs' | 'changes';
  index: number;
}

/** The lyrics in playing order: song, transition, song. */
export function medleySections(medley: MedleyState): Section[] {
  const out: Section[] = [];
  medley.chain.forEach((song, i) => {
    out.push({ key: `song-${i}`, heading: `${i + 1} · ${song.title || 'Untitled'}`, text: medley.text.songs[i] || song.lyrics, list: 'songs', index: i });
    if (i < medley.chain.length - 1) {
      out.push({ key: `change-${i}`, heading: 'Transition', text: medley.text.changes[i] ?? '', list: 'changes', index: i });
    }
  });
  return out;
}

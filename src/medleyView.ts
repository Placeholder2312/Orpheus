/** Song-page pieces used only when linked songs are played as one. */
import { playLength, readCrop } from './crop';
import { fetchAudioBytes } from './data';
import { AppError, errorCode } from './errors';
import { decodeMono, joinSongs, toBuffer } from './medleyAudio';
import { chainFor, joinedAudio, keyPlan, medleyId, memoryLevel, type Mark, type MemoryLevel } from './medley';
import { baseShift, clampShift, getStoredShift } from './music';
import { partKey, PART_LABEL, PART_ORDER, type PartKind } from './parts';
import type { PlayerLoad } from './player';
import type { Medley, OrpheusSet, Song } from './types';
import { esc, icon, icons } from './ui';

export interface MedleyState {
  id: string;
  chain: Song[];
  joined: NonNullable<Medley['audio']> | null;
  level: MemoryLevel;
  /** The recordings this phone can offer. */
  parts: PartKind[];
  /** The one recording to load when not all of them are loaded. */
  chosen: PartKind;
  marks: Mark[];
  /** Extra semitones for each song alone, on top of the shared Lower / Higher. */
  offsets: number[];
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

/** The automatic key changes the player should make now. */
export function medleyPlan(medley: MedleyState): { at: number; shift: number }[] {
  const base = medley.chain.map((song) => (medley.joined ? 0 : baseShift(song))); // a joined recording is made in the performance keys
  return keyPlan(medley.marks, base, medley.offsets);
}

export function buildMedley(set: OrpheusSet, songId: string): MedleyState | null {
  const chain = chainFor(set.songs, songId);
  if (!chain) return null;
  const id = medleyId(chain);
  if (read(loadingKey(id))) recordFailure(id); // the last load never finished
  const saved = set.medleys?.[id];
  const joined = joinedAudio(saved, chain);
  const own = PART_ORDER.filter((kind) => chain.some((song) => partKey(song, kind)));
  const parts = joined ? PART_ORDER.filter((kind) => joined[kind]) : own.length ? own : (['vocals'] as PartKind[]);
  const duration = joined ? joined.duration : chain.reduce((sum, song) => sum + playLength(song), 0);
  const marks: Mark[] = [];
  if (joined) marks.push(...joined.marks);
  else {
    let at = 0;
    for (const song of chain.slice(0, -1)) {
      at += playLength(song);
      marks.push({ start: at, next: at });
    }
  }
  const level = memoryLevel({
    seconds: duration,
    recordings: parts.length,
    deviceMemory: (navigator as Navigator & { deviceMemory?: number }).deviceMemory,
    failures: Number(read(failKey(id)) ?? 0),
  });
  const stored = read(choiceKey(id)) as PartKind | null;
  return {
    id,
    chain,
    joined,
    level,
    parts,
    chosen: stored && parts.includes(stored) ? stored : parts[0],
    marks,
    // Each song's own stored key is the truth, so changes made on a single song's page show up here too.
    offsets: chain.map((song) => clampShift(getStoredShift(song.id) - getStoredShift(id))),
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
  return medley.level === 0;
}

export function medleyParts(medley: MedleyState): PartKind[] {
  return fullMix(medley) ? medley.parts : [medley.chosen];
}

/** Loaders for the player. `onMarks` runs once the song starts are known. */
export function medleyLoaders(medley: MedleyState, onMarks: () => void, onNotice: (message: string) => void = () => undefined): PlayerLoad {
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
          onMarks();
          return toBuffer(await decodeMono(await fetchAudioBytes(joinedKey)));
        });
    } else {
      load[kind] = () => inTurn(async () => {
        const { buffer, joins, bad } = await joinSongs(
          medley.chain.map((song) => {
            const own = partKey(song, kind);
            const key = own || PART_ORDER.map((k) => partKey(song, k)).find(Boolean) || '';
            const load = async (): Promise<ArrayBuffer> => {
              try {
                return await fetchAudioBytes(key);
              } catch (caught) {
                throw new AppError(errorCode(caught), `${song.title || 'Untitled'}: ${caught instanceof Error ? caught.message : 'Could not load audio.'}`);
              }
            };
            return { load, range: readCrop(song), silent: !own && fullMix(medley) };
          }),
        );
        if (bad.length) onNotice(`The trim of ${bad.map((i) => medley.chain[i].title || 'Untitled').join(' and ')} is past the end of its recording, so all of it plays.`);
        medley.marks = joins.map((at) => ({ start: at, next: at }));
        medley.duration = buffer.duration;
        onMarks();
        return buffer;
      });
    }
  }
  return load;
}

function songKeysHtml(medley: MedleyState): string {
  return `<div class="song-keys">
    <h2>Key of each song</h2>
    <p class="muted small">Lower and Higher above change every song. Use − and + here to change just one.</p>
    ${medley.chain
      .map(
        (song, i) => `<div class="song-key-row">
      <span class="song-key-num">${i + 1}</span>
      <span class="song-key-name">${esc(song.title || 'Untitled')}</span>
      <span class="key-stepper">
        <button type="button" data-offset="${i}" data-step="-1" aria-label="Lower ${esc(song.title)} only">${icon(icons.minus, 16)}</button>
        <strong data-song-key="${i}"></strong>
        <button type="button" data-offset="${i}" data-step="1" aria-label="Raise ${esc(song.title)} only">${icon(icons.plus, 16)}</button>
      </span>
    </div>`,
      )
      .join('')}
    <button type="button" class="btn small-btn" id="song-keys-reset">Reset each song's key</button>
  </div>`;
}

/** A bar under the seek line: one button per song to jump there, with its key, and a zone where the song changes. */
export function keyStripHtml(medley: MedleyState): string {
  const total = medley.duration || 1;
  const edges = [0, ...medley.marks.map((mark) => mark.next), total];
  const pct = (n: number): string => `${Math.max(0, Math.min(100, (n / total) * 100)).toFixed(2)}%`;
  const blocks = medley.chain
    .map((song, i) => {
      const title = esc(song.title || 'Untitled');
      return `<button type="button" class="key-seg" data-seg="${i}" data-jump="${i}" title="Jump to ${title}" style="left:${pct(edges[i])};width:${pct(edges[i + 1] - edges[i])}"><span class="key-name">${title}</span><span class="key-text" data-strip-key="${i}"></span></button>`;
    })
    .join('');
  const zones = medley.marks
    .map((mark) => `<div class="key-zone" style="left:${pct(mark.start)};width:${pct(Math.max(0.5, mark.next - mark.start))}"></div><div class="key-switch" style="left:${pct(mark.next)}"></div>`)
    .join('');
  return `<div class="key-strip" id="key-strip" role="group" aria-label="Jump to a song">${blocks}${zones}</div>`;
}

export function medleyControlsHtml(medley: MedleyState): string {
  const note = medley.joined && medley.level > 0
      ? 'One recording plays at a time, to save this phone’s memory.'
    : '';
  return note ? `<div class="medley-controls"><p class="muted small">${note}</p></div>` : '';
}

/** Folded away by default: what a singer only sometimes needs. */
export function medleyMoreHtml(medley: MedleyState, singleHref: string): string {
  const changes = medley.marks
    .map((_, i) => `<button type="button" class="btn small-btn" data-change="${i}" aria-pressed="false">Repeat key change${medley.marks.length > 1 ? ` ${i + 1}` : ''}</button>`)
    .join('');
  return `<details class="medley-more">
    <summary id="more-summary">More options</summary>
    ${changes ? `<div class="medley-row">${changes}</div>` : ''}
    ${songKeysHtml(medley)}
    <a class="medley-single" href="${singleHref}" data-nav>Practice one song at a time</a>
  </details>`;
}

interface Section {
  key: string;
  heading: string;
  text: string;
  index: number;
}

/** The lyrics in playing order, one part per song. */
export function medleySections(medley: MedleyState): Section[] {
  return medley.chain.map((song, i) => ({ key: `song-${i}`, heading: `${i + 1} · ${song.title || 'Untitled'}`, text: song.lyrics, index: i }));
}

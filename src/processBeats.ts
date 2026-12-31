// Admin's "Process songs": finds the beat of every song that has none saved, with the big model only, and shares it.
import { gridMatchesAudio } from './analysisSchema';
import { medleyAudioSignature, songAudioSignature } from './audioSignature';
import { BEAT_MODEL, needsBeat, readGrid, writeGrid, gridFromModel, type Grid } from './beats';
import { accurateModel } from './accurateModel';
import { modelBeats } from './beatRun';
import { allSongs, fetchAudioBytes } from './data';
import { chainFor, joinedAudio, medleyId } from './medley';
import { partKey, partsOf } from './parts';
import { listenLimits, type Pulse } from './processHealth';
import type { OrpheusSet, Song } from './types';

export function songsWithoutBeats(set: OrpheusSet): Song[] {
  return allSongs(set).filter((song) => {
    const grid = set.analysis?.[song.id]?.grid as Grid | undefined;
    return (needsBeat(grid) || !gridMatchesAudio(grid, songAudioSignature(song))) && partsOf(song).length > 0;
  });
}

/** Something to find the beat of: a song, or a Mashup's joined recording (its id is the Mashup's id). */
export interface BeatItem {
  id: string;
  title: string;
  key: string;
  /** Which audio the beat was found for. */
  signature?: string;
}

/** Mashups with a joined recording and no saved beat: the metronome follows that one recording through every tempo change. */
export function mashupsWithoutBeats(set: OrpheusSet): BeatItem[] {
  const items: BeatItem[] = [];
  const seen = new Set<string>();
  for (const song of set.songs) {
    const chain = chainFor(set.songs, song.id);
    if (!chain || chain[0].id !== song.id) continue;
    const id = medleyId(chain);
    const audio = joinedAudio(set.medleys?.[id], chain);
    const key = audio?.track || audio?.guitar || audio?.vocals;
    const signature = audio ? medleyAudioSignature(audio) : undefined;
    const grid = set.analysis?.[id]?.grid as Grid | undefined;
    if (!audio || !key || seen.has(id) || (!needsBeat(grid) && gridMatchesAudio(grid, signature))) continue;
    seen.add(id);
    items.push({ id, title: chain.map((part) => part.title || 'Untitled').join(' + '), key, ...(signature ? { signature } : {}) });
  }
  return items;
}

/** Everything the Process button works on. */
export function beatItems(set: OrpheusSet): BeatItem[] {
  return [
    ...songsWithoutBeats(set).map((song) => ({ id: song.id, title: song.title || 'Untitled', key: beatKey(song), signature: songAudioSignature(song) })),
    ...mashupsWithoutBeats(set),
  ];
}

/** The recording the song page listens to for the beat: the full track, else the guitar, else the vocals. */
export function beatKey(song: Song): string {
  return partKey(song, 'track') || partKey(song, 'guitar') || partKey(song, 'vocals');
}

export interface ProcessResult {
  saved: Record<string, Grid>;
  /** Titles the model found no clear beat in. */
  unclear: string[];
  /** Titles whose recording could not be read. */
  unread: string[];
  /** Why the run ended early, if it did. */
  stopped: 'cancelled' | 'model' | 'save' | null;
}

async function decode(key: string): Promise<AudioBuffer> {
  return new OfflineAudioContext(1, 1, 44100).decodeAudioData(await fetchAudioBytes(key));
}

async function save(id: string, grid: Grid): Promise<boolean> {
  try {
    const response = await fetch('/api/analysis', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      // each beat has its own key on the server, so one save cannot lose another song's beat
      body: JSON.stringify({ id, grid }),
      signal: AbortSignal.timeout(30000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Stops waiting when the run is stopped, so a file that never arrives cannot hold the Stop button. */
function unlessStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(new Error('stopped'));
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

export async function processBeats(
  songs: BeatItem[],
  signal: AbortSignal,
  onStatus: (text: string) => void,
  onPulse: (pulse: Pulse) => void = () => undefined,
): Promise<ProcessResult> {
  const result: ProcessResult = { saved: {}, unclear: [], unread: [], stopped: null };
  onStatus('Getting ready.');
  onPulse({ done: 0, slowAfter: 15_000, stuckAfter: 45_000 });
  const model = await accurateModel({
    signal,
    onStatus,
    onProgress: (loaded, total) => {
      onStatus(`Getting the accurate model (83 MB) ${Math.round((loaded / total) * 100)}%`);
      onPulse({ done: loaded / total, slowAfter: 8_000, stuckAfter: 30_000 });
    },
  });
  if (!model.bytes) {
    result.stopped = signal.aborted || model.error === 'cancelled' ? 'cancelled' : 'model';
    return result;
  }
  let slowest = 0; // the longest one piece has taken on this device
  for (const [i, song] of songs.entries()) {
    if (signal.aborted) break;
    const title = song.title;
    onStatus(`${i + 1} of ${songs.length}: ${title}`);
    const at = (part: number): number => (i + part) / songs.length;
    onPulse({ done: at(0), slowAfter: 20_000, stuckAfter: 60_000 }); // fetching the recording
    let buffer: AudioBuffer;
    try {
      buffer = await unlessStopped(decode(song.key), signal);
    } catch {
      if (signal.aborted) break;
      result.unread.push(title);
      continue;
    }
    if (signal.aborted) break;
    onPulse({ done: at(0.05), ...listenLimits(slowest) });
    let last = 0;
    const map = await modelBeats(buffer, () => undefined, {
      signal,
      bytes: model.bytes,
      onPiece: (done, total) => {
        const now = Date.now();
        if (done) slowest = Math.max(slowest, now - last);
        last = now;
        onPulse({ done: at(0.05 + 0.9 * (done / total)), ...listenLimits(slowest) });
      },
    });
    if (signal.aborted) break;
    const made = map ? gridFromModel(map) : null;
    const grid = made ? { ...made, model: BEAT_MODEL, ...(song.signature ? { audioSignature: song.signature } : {}) } : null;
    if (!grid) {
      result.unclear.push(title);
      continue;
    }
    onPulse({ done: at(0.95), slowAfter: 10_000, stuckAfter: 40_000 }); // saving
    result.saved[song.id] = grid;
    if (readGrid(song.id)?.by !== 'hand') writeGrid(song.id, grid);
    if (!(await save(song.id, grid))) {
      delete result.saved[song.id];
      result.stopped = 'save';
      return result;
    }
  }
  if (signal.aborted) result.stopped = 'cancelled';
  return result;
}

/** What to tell the person when a run ends. */
export function processSummary({ saved, unclear, unread, stopped }: ProcessResult): string {
  const count = Object.keys(saved).length;
  const parts = [`Saved beats for ${count} song${count === 1 ? '' : 's'}.`];
  if (unclear.length) parts.push(`No clear beat in ${unclear.join(', ')}.`);
  if (unread.length) parts.push(`Could not open ${unread.join(', ')}.`);
  if (stopped === 'cancelled') parts.push('Stopped.');
  if (stopped === 'model') parts.push('The accurate model did not download. Try again on Wi-Fi.');
  if (stopped === 'save') parts.push('Could not save to the server, so the rest were not processed.');
  return parts.join(' ');
}

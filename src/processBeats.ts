// Admin's "Process songs": finds the beat of every song that has none saved, with the big model only, and shares it.
import { readGrid, writeGrid, gridFromModel, type Grid } from './beats';
import { accurateModel } from './accurateModel';
import { modelBeats } from './beatRun';
import { allSongs, fetchAudioBytes } from './data';
import { partKey, partsOf } from './parts';
import type { OrpheusSet, Song } from './types';

export function songsWithoutBeats(set: OrpheusSet): Song[] {
  return allSongs(set).filter((song) => !set.analysis?.[song.id]?.grid && partsOf(song).length > 0);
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

async function save(grids: Record<string, Grid>): Promise<boolean> {
  try {
    const response = await fetch('/api/analysis', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      // every save carries all of this run's beats, so a stale read on the server cannot lose an earlier one
      body: JSON.stringify({ items: Object.entries(grids).map(([id, grid]) => ({ id, grid })) }),
      signal: AbortSignal.timeout(30000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function processBeats(songs: Song[], signal: AbortSignal, onStatus: (text: string) => void): Promise<ProcessResult> {
  const result: ProcessResult = { saved: {}, unclear: [], unread: [], stopped: null };
  onStatus('Getting ready.');
  const model = await accurateModel({
    signal,
    onStatus,
    onProgress: (loaded, total) => onStatus(`Getting the accurate model (83 MB) ${Math.round((loaded / total) * 100)}%`),
  });
  if (!model.bytes) {
    result.stopped = signal.aborted || model.error === 'cancelled' ? 'cancelled' : 'model';
    return result;
  }
  for (const [i, song] of songs.entries()) {
    if (signal.aborted) break;
    const title = song.title || 'Untitled';
    onStatus(`${i + 1} of ${songs.length}: ${title}`);
    let buffer: AudioBuffer;
    try {
      buffer = await decode(beatKey(song));
    } catch {
      result.unread.push(title);
      continue;
    }
    if (signal.aborted) break;
    const map = await modelBeats(buffer, () => undefined, { signal, bytes: model.bytes });
    if (signal.aborted) break;
    const grid = map ? gridFromModel(map) : null;
    if (!grid) {
      result.unclear.push(title);
      continue;
    }
    result.saved[song.id] = grid;
    if (!readGrid(song.id)) writeGrid(song.id, grid);
    if (!(await save(result.saved))) {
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

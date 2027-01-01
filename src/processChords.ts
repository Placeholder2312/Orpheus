// Admin's "Process songs" chord worklist: deep LV-Chordia chords for individual songs
// that do not yet have a current deep result. Never touches manual chord sheets.
import type { AnalysisHeard } from './analysisSchema';
import { songAudioSignature } from './audioSignature';
import { readHeard, writeHeard } from './chordHeard';
import { allSongs } from './data';
import { LV_MODEL, LV_PROCESSING_VERSION, lvStageFraction, type LvAnalyzeOutcome } from './lvChordia';
import type { LvSession } from './lvChordiaRun';
import { partKey } from './parts';
import { createAudioCache, type AudioCache, type AudioLease } from './processAudio';
import type { Pulse } from './processHealth';
import type { OrpheusSet, Song } from './types';

export interface ChordItem {
  id: string;
  title: string;
  /** Harmony part keys: track and guitar when present, else the beat recording (vocals). */
  keys: string[];
  /** Which audio the deep result is for. */
  signature: string;
}

/** True when the song already has a manual chord sheet, which automatic analysis must never replace. */
export function hasManualSheet(set: Pick<OrpheusSet, 'chords'>, id: string): boolean {
  const text = set.chords?.[id]?.text;
  return typeof text === 'string' && text.trim().length > 0;
}

/** The harmony recordings the chord model listens to, matching the song page's chord path. */
export function harmonyKeys(song: Song): string[] {
  const harmony = (['track', 'guitar'] as const).map((kind) => partKey(song, kind)).filter(Boolean);
  if (harmony.length) return harmony;
  const fallback = partKey(song, 'vocals');
  return fallback ? [fallback] : [];
}

/** True only for a finished deep result made from this exact audio by the current processing version. */
export function hasCurrentDeepHeard(heard: AnalysisHeard | null | undefined, signature: string): boolean {
  return (
    !!heard &&
    heard.source === 'lv-chordia' &&
    heard.complete === true &&
    heard.processingVersion === LV_PROCESSING_VERSION &&
    !!signature &&
    heard.audioSignature === signature
  );
}

/**
 * Songs that need the deep chord pass. Mashup members are listed individually with their own
 * source audio; the joined Mashup recording is never used for their chords.
 */
export function songsWithoutDeepChords(
  set: OrpheusSet,
  heardFor: (id: string) => AnalysisHeard | null | undefined = readHeard,
): ChordItem[] {
  const items: ChordItem[] = [];
  for (const song of allSongs(set)) {
    if (hasManualSheet(set, song.id)) continue;
    const keys = harmonyKeys(song);
    if (!keys.length) continue;
    const signature = songAudioSignature(song);
    if (hasCurrentDeepHeard(set.analysis?.[song.id]?.heard, signature)) continue;
    if (hasCurrentDeepHeard(heardFor(song.id), signature)) continue;
    items.push({ id: song.id, title: song.title || 'Untitled', keys, signature });
  }
  return items;
}

/** Everything the Process button's chord worklist works on. */
export const chordItems = songsWithoutDeepChords;

export interface ChordResult {
  saved: Record<string, AnalysisHeard>;
  /** Titles whose audio could not be read or heard by the model. */
  failed: string[];
  /** Why the run ended early, if it did. */
  stopped: 'cancelled' | 'model' | 'save' | null;
  /** Short reason when the model could not start. */
  reason?: string;
}

export interface ChordRunOptions {
  /** Shared decoded-audio cache with the beat worklist. */
  audio?: AudioCache;
  /** Opens a deep analyzer session. Defaults to the LV-Chordia Worker. */
  openSession?: () => LvSession | Promise<LvSession>;
  /** Saves a finished result to the shared server. Defaults to PUT /api/analysis. */
  save?: (id: string, heard: AnalysisHeard) => Promise<boolean>;
  /** Stores a finished result on this device. Defaults to writeHeard. */
  writeLocal?: (id: string, heard: AnalysisHeard) => boolean | void;
}

async function openDefaultSession(): Promise<LvSession> {
  const { startLvChordiaSession } = await import('./lvChordiaRun');
  return startLvChordiaSession();
}

async function saveHeard(id: string, heard: AnalysisHeard): Promise<boolean> {
  try {
    const response = await fetch('/api/analysis', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      // each chord result has its own key on the server, so one save cannot lose a beat result
      body: JSON.stringify({ id, heard }),
      signal: AbortSignal.timeout(30000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function processChords(
  songs: ChordItem[],
  signal: AbortSignal,
  onStatus: (text: string) => void,
  onPulse: (pulse: Pulse) => void = () => undefined,
  options: ChordRunOptions = {},
): Promise<ChordResult> {
  const result: ChordResult = { saved: {}, failed: [], stopped: null };
  const total = songs.length;
  if (!total) return result;
  onStatus('Getting ready.');
  onPulse({ done: 0, slowAfter: 15_000, stuckAfter: 45_000 });
  const audio = options.audio ?? createAudioCache();
  const openSession = options.openSession ?? openDefaultSession;
  const save = options.save ?? saveHeard;
  const writeLocal = options.writeLocal ?? writeHeard;
  let session: LvSession | null = null;
  try {
    for (const [i, item] of songs.entries()) {
      if (signal.aborted) break;
      const title = item.title || 'Untitled';
      onStatus(`${i + 1} of ${total}: ${title}`);
      const at = (part: number): number => (i + Math.max(0, Math.min(1, part))) / total;
      onPulse({ done: at(0), slowAfter: 20_000, stuckAfter: 60_000 });
      let lease: AudioLease;
      try {
        lease = await audio.acquire(item.keys, signal);
      } catch {
        if (signal.aborted) break;
        result.failed.push(title);
        continue;
      }
      try {
        if (signal.aborted) break;
        if (!session) {
          try {
            session = await openSession();
          } catch {
            if (!signal.aborted) {
              result.stopped = 'model';
              result.reason = 'The chord model could not start.';
            }
            return result;
          }
        }
        if (signal.aborted) break;
        onPulse({ done: at(0.03), slowAfter: 30_000, stuckAfter: 120_000 });
        let outcome: LvAnalyzeOutcome;
        try {
          outcome = await session.analyze(lease.buffers, {
            ...(signal ? { signal } : {}),
            onProgress: (progress) => {
              if (signal.aborted) return;
              onPulse({
                done: at(0.05 + 0.9 * lvStageFraction(progress.stage, progress.fraction)),
                slowAfter: 30_000,
                stuckAfter: 120_000,
              });
            },
          });
        } catch {
          if (signal.aborted) break;
          result.failed.push(title);
          continue;
        }
        // A result that arrives after Stop is stale and must not be saved.
        if (signal.aborted) break;
        if (outcome.status === 'cancelled') {
          result.failed.push(title);
          continue;
        }
        if (outcome.status === 'error') {
          if (outcome.fatal) {
            result.stopped = 'model';
            result.reason = outcome.message;
            return result;
          }
          result.failed.push(title);
          continue;
        }
        if (!outcome.heard.length) {
          result.failed.push(title);
          continue;
        }
        const entry: AnalysisHeard = {
          seconds: outcome.seconds,
          heard: outcome.heard,
          source: 'lv-chordia',
          model: LV_MODEL,
          processingVersion: LV_PROCESSING_VERSION,
          audioSignature: item.signature,
          complete: true,
        };
        onPulse({ done: at(0.98), slowAfter: 10_000, stuckAfter: 40_000 });
        result.saved[item.id] = entry;
        writeLocal(item.id, entry);
        if (!(await save(item.id, entry))) {
          // A result that did not reach the server is not counted as saved, like the beat worklist.
          delete result.saved[item.id];
          result.stopped = 'save';
          return result;
        }
      } finally {
        lease.release();
      }
    }
    if (signal.aborted) result.stopped = 'cancelled';
    return result;
  } finally {
    session?.dispose();
  }
}

/** What to tell the person when the chord worklist ends. */
export function chordSummary({ saved, failed, stopped, reason }: ChordResult): string {
  const count = Object.keys(saved).length;
  const parts = [`Saved chords for ${count} song${count === 1 ? '' : 's'}.`];
  if (failed.length) parts.push(`Could not hear ${failed.join(', ')}.`);
  if (stopped === 'cancelled') parts.push('Stopped.');
  if (stopped === 'model') parts.push(reason || 'The chord model could not start.');
  if (stopped === 'save') parts.push('Could not save to the server, so the rest were not processed.');
  return parts.join(' ');
}
